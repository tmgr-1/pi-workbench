import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { ensureDir, sha256 } from "../core/fs.js";
import { BrowserEgressProxy, hostnameMatches, normalizeHostname, privateAddress as isPrivateAddress } from "./egress-proxy.js";

async function waitForFile(path, child, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new PiWorkError("SANDBOX_UNAVAILABLE", `Browser exited before CDP was ready (exit ${child.exitCode})`);
    try {
      const value = await readFile(path, "utf8");
      if (value.trim()) return value;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new PiWorkError("SANDBOX_UNAVAILABLE", "Timed out waiting for the browser debugging endpoint");
}

class CdpConnection {
  constructor(url) {
    this.url = url;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connection timeout")), 5000);
      this.socket.addEventListener("open", () => { clearTimeout(timer); resolvePromise(); }, { once: true });
      this.socket.addEventListener("error", (event) => { clearTimeout(timer); reject(event.error ?? new Error("CDP connection failed")); }, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new PiWorkError("VALIDATION_FAILED", `CDP error: ${message.error.message}`, { details: message.error }));
        else pending.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
      }
    });
    this.socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("CDP connection closed"));
      this.pending.clear();
    });
    return this;
  }

  send(method, params = {}) {
    invariant(this.socket?.readyState === WebSocket.OPEN, "SANDBOX_UNAVAILABLE", "Browser CDP connection is not open");
    const id = this.nextId++;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method, timeoutMs = 10000) {
    return new Promise((resolvePromise, reject) => {
      const listener = (params) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) ?? []).filter((item) => item !== listener));
        resolvePromise(params);
      };
      const timer = setTimeout(() => {
        this.listeners.set(method, (this.listeners.get(method) ?? []).filter((item) => item !== listener));
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
    });
  }

  on(method, listener) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
    return () => this.listeners.set(method, (this.listeners.get(method) ?? []).filter((item) => item !== listener));
  }

  close() {
    this.socket?.close();
  }
}

export class BrowserAdapter {
  constructor(config, store, sandbox) {
    this.config = config;
    this.store = store;
    this.sandbox = sandbox;
    this.sessions = new Map();
  }

  async executable() {
    const configured = this.config.browser.executable;
    const candidates = configured !== "auto" ? [configured] : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
    for (const candidate of candidates) {
      try {
        const metadata = await stat(candidate);
        if (metadata.isFile() || metadata.isSymbolicLink()) return candidate;
      } catch {}
    }
    throw new PiWorkError("SANDBOX_UNAVAILABLE", "Chrome/Chromium executable was not found");
  }

  async ensure(context) {
    if (this.sessions.has(context.runId)) return this.sessions.get(context.runId);
    const executable = await this.executable();
    const profile = join(this.config.browser.profileRoot, context.goalId, context.workItemId, context.runId);
    const temporary = join(this.config.paths.stateDir, "tmp", context.runId, "browser");
    await ensureDir(profile);
    await ensureDir(temporary);
    const allowedDomains = [...this.config.browser.allowedDomains, ...(context.permission.network.domains ?? [])];
    const egress = new BrowserEgressProxy(allowedDomains, {
      onBlocked: (entry) => {
        let origin = "invalid-url";
        try { origin = new URL(entry.url).origin; } catch {}
        return this.store.appendEvent("browser.egress_blocked", { origin, reason: entry.reason }, context).catch(() => {});
      },
    });
    let child = null;
    let stderr = "";
    try {
      const proxyPort = await egress.start();
      const canonicalExecutable = await import("node:fs/promises").then((module) => module.realpath(executable));
      const bwrap = await this.sandbox.buildArguments({
        workspace: profile,
        workspaceWritable: true,
        cwd: profile,
        temporary,
        network: true,
        dieWithParent: true,
        // These are Chrome runtime data, not user configuration. Mount them
        // read-only and individually so the otherwise synthetic /etc and /var do
        // not expose unrelated host state.
        runtimePaths: [dirname(canonicalExecutable), "/etc/machine-id", "/etc/fonts", "/var/cache/fontconfig"],
        path: "/usr/local/bin:/usr/bin:/bin",
        environmentOverrides: { PI_WORK_BROWSER: "1" },
      });
      bwrap.push("--", executable,
        "--headless=new",
        // Chrome is always launched inside our mandatory bubblewrap user/mount/PID
        // namespace. Its distro SUID helper cannot operate there, so disable only
        // Chrome's inner sandbox instead of weakening the outer Workbench sandbox.
        "--no-sandbox",
        "--disable-setuid-sandbox",
        `--proxy-server=http://127.0.0.1:${proxyPort}`,
        "--proxy-bypass-list=<-loopback>",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
        "--disable-quic",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-dev-shm-usage",
        "--disable-features=OptimizationHints,MediaRouter",
        "about:blank");
      child = spawn(this.sandbox.backend, bwrap, { stdio: ["ignore", "ignore", "pipe"], detached: true });
      child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-16000); });
      child.on("error", () => {});
      const endpoint = await waitForFile(join(profile, "DevToolsActivePort"), child);
      const [port] = endpoint.trim().split("\n");
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      const page = targets.find((target) => target.type === "page");
      invariant(page?.webSocketDebuggerUrl, "SANDBOX_UNAVAILABLE", "Chrome did not expose a page target");
      const cdp = await new CdpConnection(page.webSocketDebuggerUrl).connect();
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      await cdp.send("Accessibility.enable");
      const session = { child, cdp, egress, profile, temporary, port: Number(port), currentOrigin: null, mutatingRequestAllowance: null, stderr: () => stderr };
      cdp.on("Fetch.requestPaused", (event) => {
        const method = String(event.request?.method ?? "GET").toUpperCase();
        const target = event.request?.url ?? "invalid-url";
        let origin = null;
        try { origin = new URL(target).origin; } catch {}
        const allowance = session.mutatingRequestAllowance;
        const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
        const permitted = !mutating || allowance && allowance.remaining > 0 && allowance.expiresAt > Date.now() && allowance.origin === origin;
        if (permitted) {
          if (mutating) allowance.remaining -= 1;
          cdp.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
        } else {
          egress.recordBlocked(target, `mutating-method-${method}`);
          cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        }
      });
      await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "http://*", requestStage: "Request" }, { urlPattern: "https://*", requestStage: "Request" }] });
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
      this.sessions.set(context.runId, session);
      return session;
    } catch (error) {
      try { if (child?.pid) process.kill(-child.pid, "SIGKILL"); } catch {}
      await egress.close().catch(() => {});
      throw new PiWorkError("SANDBOX_UNAVAILABLE", "Could not start isolated browser", { cause: error, details: { stderr } });
    }
  }

  async checkUrl(raw, context, session) {
    let url;
    try { url = new URL(raw); } catch { throw new PiWorkError("VALIDATION_FAILED", "Invalid browser URL"); }
    invariant(["http:", "https:"].includes(url.protocol), "PERMISSION_DENIED", "Browser navigation only allows HTTP(S)");
    invariant(!url.username && !url.password, "PERMISSION_DENIED", "Credentials in URLs are forbidden");
    const allowedDomains = [...this.config.browser.allowedDomains, ...(context.permission.network.domains ?? [])].map((item) => item.toLowerCase());
    const explicitlyAllowed = allowedDomains.some((domain) => hostnameMatches(url.hostname, domain));
    if (!explicitlyAllowed) {
      invariant(this.config.browser.allowPublicReadNavigation, "APPROVAL_REQUIRED", `Browser domain requires Approval: ${url.hostname}`);
      const addresses = await lookup(normalizeHostname(url.hostname), { all: true });
      invariant(addresses.length > 0 && addresses.every((entry) => !isPrivateAddress(entry.address)), "PERMISSION_DENIED", "Browser navigation to private or loopback addresses requires an explicit domain allowlist");
    }
    if (session.currentOrigin && session.currentOrigin !== url.origin && !explicitlyAllowed) {
      const approval = await this.store.requestApproval({
        goalId: context.goalId,
        workItemId: context.workItemId,
        runId: context.runId,
        type: "network",
        reason: `Browser cross-origin navigation from ${session.currentOrigin} to ${url.origin}`,
        requestedScope: { domain: normalizeHostname(url.hostname), action: "navigate" },
        proposedAction: `Navigate to ${url.origin}`,
      });
      throw new PiWorkError("APPROVAL_REQUIRED", "Cross-origin browser navigation requires Approval", { details: { approvalId: approval.id, action: `navigate ${url.origin}` } });
    }
    return url;
  }

  hasActionGrant(action, input, context) {
    const session = this.sessions.get(context.runId);
    const currentUrl = session?.currentOrigin ?? null;
    return context.permission.grants.some((grant) => {
      if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) return false;
      if (grant.type !== "credential") return false;
      const scope = grant.requestedScope ?? {};
      if (scope.action !== action) return false;
      if (scope.selector && scope.selector !== input.selector) return false;
      if (scope.url && scope.url !== input.url && scope.url !== currentUrl) return false;
      if (scope.valueSha256 && scope.valueSha256 !== sha256(String(input.value ?? ""))) return false;
      return true;
    });
  }

  async navigate(raw, context) {
    const session = await this.ensure(context);
    const url = await this.checkUrl(raw, context, session);
    const explicitlyAllowed = [...this.config.browser.allowedDomains, ...(context.permission.network.domains ?? [])].some((domain) => hostnameMatches(url.hostname, domain));
    session.egress.authorizeNavigation(url, { allowPrivate: explicitlyAllowed });
    const blockedBefore = session.egress.blocked.length;
    const loaded = session.cdp.once("Page.loadEventFired", 15000).catch(() => null);
    const result = await session.cdp.send("Page.navigate", { url: url.href });
    if (result.errorText && session.egress.blocked.length > blockedBefore) {
      const blocked = session.egress.blocked.at(-1);
      await this.checkUrl(blocked.url, context, { ...session, currentOrigin: session.currentOrigin ?? url.origin });
    }
    invariant(!result.errorText, "VALIDATION_FAILED", `Browser navigation failed: ${result.errorText}`);
    await loaded;
    const location = await this.evaluate(session, "location.href");
    const final = await this.checkUrl(location, context, { ...session, currentOrigin: session.currentOrigin ?? url.origin });
    session.currentOrigin = final.origin;
    return { url: final.href, origin: final.origin, frameId: result.frameId };
  }

  async evaluate(session, expression) {
    const result = await session.cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new PiWorkError("VALIDATION_FAILED", "Browser evaluation failed", { details: { text: result.exceptionDetails.text } });
    return result.result?.value;
  }

  async structure(context) {
    const session = await this.ensure(context);
    const tree = await session.cdp.send("Accessibility.getFullAXTree", { depth: 12 });
    const nodes = (tree.nodes ?? []).filter((node) => !node.ignored).slice(0, 2000).map((node) => ({
      nodeId: node.nodeId,
      role: node.role?.value ?? null,
      name: node.name?.value ?? "",
      value: node.value?.value ?? null,
      disabled: node.properties?.find((property) => property.name === "disabled")?.value?.value ?? false,
    }));
    return { url: await this.evaluate(session, "location.href"), title: await this.evaluate(session, "document.title"), nodes, truncated: (tree.nodes?.length ?? 0) > nodes.length };
  }

  async screenshot(input, context) {
    const session = await this.ensure(context);
    const capture = await session.cdp.send("Page.captureScreenshot", { format: input.format === "jpeg" ? "jpeg" : "png", quality: input.format === "jpeg" ? Math.min(input.quality ?? 85, 95) : undefined, captureBeyondViewport: input.fullPage === true });
    const buffer = Buffer.from(capture.data, "base64");
    const ref = await this.store.createContext(context.goalId, { workItemId: context.workItemId, sessionId: context.sessionId, kind: "RESEARCH", title: `Browser screenshot: ${await this.evaluate(session, "document.title")}`, summary: `Screenshot from ${await this.evaluate(session, "location.href")}`, content: buffer, mediaType: input.format === "jpeg" ? "image/jpeg" : "image/png", source: { url: await this.evaluate(session, "location.href") }, trustLevel: "untrusted-external" });
    return { contextRefId: ref.id, byteLength: buffer.length, mediaType: ref.mediaType };
  }

  async elementInfo(session, selector) {
    const serialized = JSON.stringify(String(selector));
    return this.evaluate(session, `(() => { const e=document.querySelector(${serialized}); if(!e) return null; return {tag:e.tagName.toLowerCase(),type:(e.type||'').toLowerCase(),text:(e.innerText||e.value||e.getAttribute('aria-label')||'').slice(0,300),href:e.href||null,formMethod:e.form?.method||null}; })()`);
  }

  async requireActionApproval(action, input, context) {
    if (this.hasActionGrant(action, input, context)) return false;
    const session = this.sessions.get(context.runId);
    const approval = await this.store.requestApproval({
      goalId: context.goalId,
      workItemId: context.workItemId,
      runId: context.runId,
      type: "credential",
      reason: `Browser action requires user confirmation: ${action}`,
      requestedScope: {
        action,
        selector: input.selector ?? null,
        url: session?.currentOrigin ?? input.url ?? null,
        ...(input.value === undefined ? {} : { valueSha256: sha256(String(input.value)), valueLength: String(input.value).length }),
      },
      proposedAction: `${action} in the isolated browser profile`,
    });
    throw new PiWorkError("APPROVAL_REQUIRED", `Browser action requires Approval: ${action}`, { details: { approvalId: approval.id, action } });
  }

  async click(input, context) {
    const session = await this.ensure(context);
    invariant(typeof input.selector === "string" && input.selector.length <= 1000, "VALIDATION_FAILED", "A bounded CSS selector is required");
    const info = await this.elementInfo(session, input.selector);
    invariant(info, "NOT_FOUND", "Browser element was not found");
    const text = `${info.text} ${info.href ?? ""}`.toLowerCase();
    let action = input.action ?? "click";
    if (info.type === "submit" || info.tag === "button" && /(submit|send|publish|delete|remove|buy|purchase|pay|grant|authorize|login|sign in)/i.test(text)) action = "submit-form";
    if (info.href) {
      const target = await this.checkUrl(info.href, context, session);
      const explicit = [...this.config.browser.allowedDomains, ...(context.permission.network.domains ?? [])].some((domain) => hostnameMatches(target.hostname, domain));
      session.egress.authorizeNavigation(target, { allowPrivate: explicit });
    }
    if (this.config.browser.requireApprovalFor.includes(action)) {
      await this.requireActionApproval(action, input, context);
      session.mutatingRequestAllowance = { origin: session.currentOrigin, remaining: 1, expiresAt: Date.now() + 10_000 };
    }
    const selector = JSON.stringify(input.selector);
    const loaded = info.href ? session.cdp.once("Page.loadEventFired", 3000).catch(() => null) : null;
    const clicked = await this.evaluate(session, `(() => { const e=document.querySelector(${selector}); if(!e) return false; e.click(); return true; })()`);
    if (loaded) await loaded;
    const location = await this.evaluate(session, "location.href");
    const final = await this.checkUrl(location, context, session);
    session.currentOrigin = final.origin;
    return { clicked, element: info, url: final.href };
  }

  async input(input, context) {
    const session = await this.ensure(context);
    invariant(typeof input.selector === "string" && typeof input.value === "string", "VALIDATION_FAILED", "browser_input requires selector and value");
    await this.requireActionApproval(input.action ?? "enter-sensitive-data", input, context);
    const selector = JSON.stringify(input.selector);
    const value = JSON.stringify(input.value);
    const changed = await this.evaluate(session, `(() => { const e=document.querySelector(${selector}); if(!e) return false; e.focus(); e.value=${value}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
    return { changed };
  }

  async closeRun(runId) {
    const session = this.sessions.get(runId);
    if (!session) return;
    this.sessions.delete(runId);
    session.cdp.close();
    try { process.kill(-session.child.pid, "SIGTERM"); } catch {}
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    try { process.kill(-session.child.pid, "SIGKILL"); } catch {}
    await session.egress.close().catch(() => {});
    await rm(session.temporary, { recursive: true, force: true });
  }

  async closeAll() {
    await Promise.all([...this.sessions.keys()].map((runId) => this.closeRun(runId)));
  }
}

export { CdpConnection, isPrivateAddress };
