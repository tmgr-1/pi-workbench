import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { ensureDir, sha256 } from "../core/fs.js";
import { BrowserEgressProxy } from "./egress-proxy.js";
import { NetworkPolicy, privateAddress as isPrivateAddress, sensitiveData } from "../permissions/network-policy.js";
import { attachmentResponse, requestPinned } from "../network/http-client.js";
import { authorizeGrant } from "../permissions/approval-grants.js";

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
    this.network = new NetworkPolicy(config, store);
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
    if (this.sessions.has(context.runId)) {
      const session = this.sessions.get(context.runId);
      session.context = context;
      return session;
    }
    const executable = await this.executable();
    const profile = join(this.config.browser.profileRoot, context.goalId, context.workItemId, context.runId);
    const temporary = join(this.config.paths.stateDir, "tmp", context.runId, "browser");
    await ensureDir(profile);
    await ensureDir(temporary);
    // Fail closed for traffic outside the controlled page target (workers,
    // popups, WebSockets, background Chrome traffic). Page HTTP(S) requests are
    // fulfilled through the same inspecting, DNS-pinned transport as web-fetch.
    const egress = new BrowserEgressProxy([], {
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
      const session = { child, cdp, egress, profile, temporary, context, port: Number(port), currentOrigin: null, policyErrors: [], abort: new AbortController(), stderr: () => stderr };
      cdp.on("Fetch.requestPaused", (event) => {
        this.fulfillRequest(session, event, session.context).catch(async error => {
          session.policyErrors.push(error);
          if (session.policyErrors.length > 100) session.policyErrors.shift();
          egress.recordBlocked(event.request?.url ?? "invalid-url", error.code ?? "request-failed");
          await cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        });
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

  async fulfillRequest(session, event, context) {
    const parent = context.approvalUse;
    const use = { id: randomUUID(), toolName: "browser.request", active: Boolean(parent?.active), grants: new Map(), parent };
    context = { ...context, approvalUse: use, approvalProbe: false };
    try {
      const request = event.request;
      const headers = Object.fromEntries(Object.entries(request.headers ?? {}).filter(([key]) => !/^(host|connection|content-length|transfer-encoding|proxy-.*|accept-encoding)$/i.test(key)).map(([key, value]) => [key.toLowerCase(), String(value)]));
      // CDP omits file parts from postData; silently forwarding it would approve a
      // different request. Explicit uploads use web-cli-fetch bodyPath instead.
      invariant((!request.postDataEntries || request.postDataEntries.every(entry => typeof entry.bytes === "string") && Buffer.concat(request.postDataEntries.map(entry => Buffer.from(entry.bytes, "base64"))).toString("utf8") === request.postData) && (!request.hasPostData || typeof request.postData === "string"), "PERMISSION_DENIED", "Opaque browser uploads are not supported; use web-cli-fetch with bodyPath and sensitive/sourcePaths declarations");
      const input = { url: request.url, method: request.method, headers, body: request.postData ?? "", sensitive: session.sensitiveInput === true, effect: session.externalAction ? "external-change" : "read" };
      const target = await this.network.request(input, context);
      const response = await requestPinned(target.url, target.endpoint, {
        ...input, signal: AbortSignal.any([session.abort.signal, AbortSignal.timeout(this.config.web.timeoutMs)]), maxBytes: this.config.web.maxResponseBytes,
        onResponse: result => invariant(event.resourceType !== "Document" || !attachmentResponse(result.headers), "PERMISSION_DENIED", "Browser file download blocked; use web_download with an explicit destination to request download Approval"),
      });
      const responseHeaders = Object.entries(response.headers).filter(([key]) => !/^(transfer-encoding|connection|content-length)$/i.test(key)).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).filter(value => value !== undefined).map(value => ({ name, value: String(value) })));
      await session.cdp.send("Fetch.fulfillRequest", { requestId: event.requestId, responseCode: response.status, responseHeaders, body: response.body.toString("base64") });
    } finally {
      use.active = false;
    }
  }

  throwPolicyError(session) {
    const error = session.policyErrors.shift();
    if (error) throw error;
  }

  async checkUrl(raw, context) {
    // Admission/after-navigation checks perform no HTTP request. Only the
    // inspected transport in fulfillRequest consumes a network one-shot.
    return (await this.network.request({ url: raw, method: "GET" }, { ...context, approvalProbe: true })).url;
  }

  async hasActionGrant(action, input, context) {
    const session = this.sessions.get(context.runId);
    const currentUrl = session?.currentOrigin ?? null;
    const grants = [...context.permission.grants].sort((left, right) => Number(left.grantMode === "once") - Number(right.grantMode === "once"));
    for (const grant of grants) {
      if (grant.type !== "credential") continue;
      const scope = grant.requestedScope ?? {};
      if (scope.action !== action) continue;
      if (scope.selector !== input.selector || scope.url !== currentUrl) continue;
      if (input.value !== undefined && scope.valueSha256 !== sha256(String(input.value))) continue;
      if (await authorizeGrant(this.store, grant, context)) return true;
    }
    return false;
  }

  async navigate(raw, context) {
    const session = await this.ensure(context);
    const url = await this.checkUrl(raw, context, session);
    session.sensitiveInput = false;
    session.externalAction = false;
    const loaded = session.cdp.once("Page.loadEventFired", 15000).catch(() => null);
    const result = await session.cdp.send("Page.navigate", { url: url.href });
    this.throwPolicyError(session);
    invariant(!result.errorText, "VALIDATION_FAILED", `Browser navigation failed: ${result.errorText}`);
    await loaded;
    this.throwPolicyError(session);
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
    this.throwPolicyError(session);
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
    if (await this.hasActionGrant(action, input, context)) return false;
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
    const dangerous = (info.tag === "button" || info.type === "submit") && /(\b(send|publish|delete|remove|buy|purchase|pay|grant|authorize|login|sign in)\b|发送|发布|删除|购买|支付|付款|授权|登录)/i.test(text);
    if (dangerous) action = "external-change";
    if (info.href) {
      await this.checkUrl(info.href, context);
    }
    if (dangerous || action === "external-change" || !["submit-form", "upload-file"].includes(action) && this.config.browser.requireApprovalFor.includes(action)) {
      await this.requireActionApproval(action, input, context);
      session.externalAction = true;
    }
    const selector = JSON.stringify(input.selector);
    const loaded = info.href ? session.cdp.once("Page.loadEventFired", 3000).catch(() => null) : null;
    const clicked = await this.evaluate(session, `(() => { const e=document.querySelector(${selector}); if(!e) return false; e.click(); return true; })()`);
    if (loaded) await loaded;
    this.throwPolicyError(session);
    const location = await this.evaluate(session, "location.href");
    const final = await this.checkUrl(location, context, session);
    session.currentOrigin = final.origin;
    return { clicked, element: info, url: final.href };
  }

  async input(input, context) {
    const session = await this.ensure(context);
    invariant(typeof input.selector === "string" && typeof input.value === "string", "VALIDATION_FAILED", "browser_input requires selector and value");
    const info = await this.elementInfo(session, input.selector);
    invariant(info, "NOT_FOUND", "Browser element was not found");
    const sensitive = info.type === "password" || input.action === "enter-sensitive-data" || sensitiveData({ body: input.value, sensitive: input.sensitive === true, sourcePaths: input.sourcePaths ?? [] }, this.network.settings).length > 0;
    if (sensitive) {
      await this.requireActionApproval("enter-sensitive-data", input, context);
      session.sensitiveInput = true;
    }
    const selector = JSON.stringify(input.selector);
    const value = JSON.stringify(input.value);
    const changed = await this.evaluate(session, `(() => { const e=document.querySelector(${selector}); if(!e) return false; e.focus(); e.value=${value}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
    return { changed };
  }

  async closeRun(runId) {
    const session = this.sessions.get(runId);
    if (!session) return;
    this.sessions.delete(runId);
    session.abort.abort();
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
