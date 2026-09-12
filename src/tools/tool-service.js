import { constants } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns/promises";
import { open, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { atomicWrite, ensureDir, sha256 } from "../core/fs.js";
import { PermissionBroker } from "../permissions/permission-broker.js";
import { hostnameMatches, normalizeHostname, privateAddress } from "../browser/egress-proxy.js";

const TEXT_LIMIT = 1024 * 1024;

async function readRegularNoFollow(path, maximum = TEXT_LIMIT) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile(), "PERMISSION_DENIED", "Tool target must remain a regular file");
    invariant(metadata.size <= maximum, "VALIDATION_FAILED", "Tool target is too large");
    return { content: await handle.readFile({ encoding: "utf8" }), metadata };
  } finally {
    await handle.close();
  }
}

function safeResult(value) {
  return { ok: true, ...value };
}

function safeRegex(pattern, flags = "") {
  invariant(typeof pattern === "string" && pattern.length <= 1000, "VALIDATION_FAILED", "Search pattern is invalid or too long");
  invariant(/^[gimsuy]*$/.test(flags), "VALIDATION_FAILED", "Unsupported regular expression flags");
  try {
    return new RegExp(pattern, flags.includes("g") ? flags : `${flags}g`);
  } catch (error) {
    throw new PiWorkError("VALIDATION_FAILED", "Invalid regular expression", { cause: error });
  }
}

async function walk(root, options = {}) {
  const results = [];
  const maximum = options.maximum ?? 5000;
  const visit = async (directory, depth) => {
    if (depth > (options.maxDepth ?? 20) || results.length >= maximum) return;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (results.length >= maximum) return;
      const path = join(directory, entry.name);
      const rel = relative(root, path);
      if (entry.isSymbolicLink()) continue;
      if (options.ignore?.some((item) => rel === item || rel.startsWith(`${item}${sep}`))) continue;
      if (entry.isDirectory()) await visit(path, depth + 1);
      else if (entry.isFile()) results.push({ path, relative: rel });
    }
  };
  await visit(root, 0);
  return { items: results, truncated: results.length >= maximum };
}

function requestPinned(target, endpoint, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = transport({
      protocol: target.protocol,
      hostname: normalizeHostname(target.hostname),
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: { "user-agent": "Pi-Workbench/0.3", accept: "*/*" },
      family: endpoint.family,
      lookup: (_hostname, _options, callback) => callback(null, endpoint.address, endpoint.family),
    }, (response) => {
      const chunks = [];
      let length = 0;
      response.on("data", (chunk) => {
        length += chunk.length;
        if (length > options.maxBytes) {
          request.destroy(new PiWorkError("VALIDATION_FAILED", "Remote content is too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.once("end", () => resolvePromise({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      response.once("error", reject);
    });
    request.once("error", reject);
    const abort = () => request.destroy(new PiWorkError("VALIDATION_FAILED", "HTTP request was aborted", { retryable: true }));
    options.signal?.addEventListener("abort", abort, { once: true });
    request.once("close", () => options.signal?.removeEventListener("abort", abort));
    request.end();
  });
}

export class ToolService {
  constructor(config, store, sandbox, browser = null, processManager = null) {
    this.config = config;
    this.store = store;
    this.sandbox = sandbox;
    this.browser = browser;
    this.processManager = processManager;
    this.permissions = new PermissionBroker(config, store);
  }

  async execute(name, input, context) {
    const started = Date.now();
    await this.store.appendEvent("tool.started", { tool: name, input: this.auditInput(name, input) }, context);
    try {
      const handler = this.handlers()[name];
      if (!handler) throw new PiWorkError("PERMISSION_DENIED", `Tool is not available to ${context.role}: ${name}`);
      const result = await handler(input ?? {}, context);
      await this.store.appendEvent("tool.completed", { tool: name, durationMs: Date.now() - started, resultSummary: this.resultSummary(result) }, context);
      return result;
    } catch (error) {
      await this.store.appendEvent("tool.denied", { tool: name, durationMs: Date.now() - started, code: error.code ?? "TOOL_ERROR", message: error.message }, context);
      throw error;
    }
  }

  handlers() {
    return {
      read: this.read.bind(this),
      write: this.write.bind(this),
      edit: this.edit.bind(this),
      ls: this.list.bind(this),
      find: this.find.bind(this),
      grep: this.grep.bind(this),
      bash: this.bash.bind(this),
      web_cli_fetch: this.webFetch.bind(this),
      web_cli_search: this.webSearch.bind(this),
      "web-cli-fetch": this.webFetch.bind(this),
      "web-cli-search": this.webSearch.bind(this),
      browser_navigate: this.browserNavigate.bind(this),
      browser_structure: this.browserStructure.bind(this),
      browser_screenshot: this.browserScreenshot.bind(this),
      browser_click: this.browserClick.bind(this),
      browser_input: this.browserInput.bind(this),
      approval_request: this.approvalRequest.bind(this),
      context_list: this.contextList.bind(this),
      context_search: this.contextSearch.bind(this),
      context_open: this.contextOpen.bind(this),
      context_open_chunk: this.contextOpen.bind(this),
      context_info: this.contextInfo.bind(this),
      process_start: this.processStart.bind(this),
      process_status: this.processStatus.bind(this),
      process_log: this.processLog.bind(this),
      process_stop: this.processStop.bind(this),
    };
  }

  ensureWorker(context) {
    invariant(context.role === "WORKER", "PERMISSION_DENIED", "This tool is Worker-only");
  }

  async pathRequest(context, inputPath, access, reason) {
    const runTemporary = join(this.config.paths.stateDir, "tmp", context.runId, "root");
    await ensureDir(runTemporary);
    const raw = inputPath ?? ".";
    const isTemporary = raw === "/tmp" || raw.startsWith("/tmp/");
    const translated = isTemporary ? join(runTemporary, relative("/tmp", raw)) : raw;
    const translateRoots = (roots) => roots.map((root) => root === "/tmp" ? runTemporary : root);
    const scoped = {
      ...context,
      permission: {
        ...context.permission,
        readableRoots: translateRoots(context.permission.readableRoots),
        writableRoots: translateRoots(context.permission.writableRoots),
      },
    };
    const canonical = await this.permissions.requirePath(scoped, translated, access, reason);
    const displayPath = canonical === runTemporary || canonical.startsWith(`${runTemporary}${sep}`)
      ? `/tmp${canonical.slice(runTemporary.length)}`
      : canonical;
    return { canonical, displayPath, scoped, runTemporary };
  }

  async read(input, context) {
    this.ensureWorker(context);
    const requested = await this.pathRequest(context, input.path, "read", input.reason ?? "Read a file for the current Brief");
    const path = requested.canonical;
    const offset = Math.max(0, Number(input.offset ?? 0));
    const maxBytes = Math.min(Math.max(1, Number(input.maxBytes ?? 131072)), TEXT_LIMIT);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const current = await handle.stat();
      invariant(current.isFile(), "PERMISSION_DENIED", "read target changed type during access");
      const length = Math.max(0, Math.min(maxBytes, current.size - offset));
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const content = buffer.subarray(0, bytesRead).toString("utf8");
      if (current.size > this.config.context.objectizeToolOutputAfterBytes) {
        const ref = await this.store.createContext(context.goalId, {
          workItemId: context.workItemId,
          sessionId: context.sessionId,
          kind: "CODE",
          title: `File chunk: ${requested.displayPath}`,
          summary: `Bounded file chunk (${bytesRead} of ${current.size} bytes); opened from byte ${offset}`,
          content: buffer.subarray(0, bytesRead),
          source: { path, toolCallId: context.toolCallId },
        });
        return safeResult({ path: requested.displayPath, content, bytesRead, totalBytes: current.size, truncated: offset + bytesRead < current.size, contextRefId: ref.id });
      }
      return safeResult({ path: requested.displayPath, content, bytesRead, totalBytes: current.size, truncated: offset + bytesRead < current.size });
    } finally {
      await handle.close();
    }
  }

  async write(input, context) {
    this.ensureWorker(context);
    invariant(typeof input.content === "string", "VALIDATION_FAILED", "write.content must be a string");
    const requested = await this.pathRequest(context, input.path, "write", input.reason ?? "Write a file for the current Brief");
    const path = requested.canonical;
    await atomicWrite(path, input.content, { mode: input.executable ? 0o700 : 0o600 });
    return safeResult({ path: requested.displayPath, bytesWritten: Buffer.byteLength(input.content), sha256: sha256(input.content) });
  }

  async edit(input, context) {
    this.ensureWorker(context);
    invariant(typeof input.oldText === "string" && typeof input.newText === "string", "VALIDATION_FAILED", "edit requires oldText and newText strings");
    invariant(input.oldText.length > 0, "VALIDATION_FAILED", "edit.oldText must not be empty");
    const requested = await this.pathRequest(context, input.path, "write", input.reason ?? "Edit a file for the current Brief");
    const path = requested.canonical;
    const { content: original } = await readRegularNoFollow(path);
    const occurrences = original.split(input.oldText).length - 1;
    invariant(occurrences === 1 || input.replaceAll === true && occurrences > 0, "VALIDATION_FAILED", `edit match count is ${occurrences}; expected exactly one`);
    const updated = input.replaceAll ? original.split(input.oldText).join(input.newText) : original.replace(input.oldText, input.newText);
    await atomicWrite(path, updated);
    return safeResult({ path: requested.displayPath, replacements: input.replaceAll ? occurrences : 1, sha256: sha256(updated) });
  }

  async list(input, context) {
    this.ensureWorker(context);
    const requested = await this.pathRequest(context, input.path ?? ".", "read", "List a directory for the current Brief");
    const path = requested.canonical;
    const entries = await readdir(path, { withFileTypes: true });
    return safeResult({ path: requested.displayPath, entries: entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 2000).map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "symlink" : "other" })), truncated: entries.length > 2000 });
  }

  async find(input, context) {
    this.ensureWorker(context);
    const requested = await this.pathRequest(context, input.path ?? ".", "read", "Find files for the current Brief");
    const root = requested.canonical;
    const pattern = input.pattern ? safeRegex(input.pattern, input.caseSensitive === false ? "i" : "") : null;
    const walked = await walk(root, { maximum: Math.min(input.limit ?? 2000, 5000), maxDepth: Math.min(input.maxDepth ?? 20, 50), ignore: [".git", "node_modules"] });
    const paths = walked.items.filter((item) => {
      if (!pattern) return true;
      pattern.lastIndex = 0;
      return pattern.test(item.relative);
    }).map((item) => item.relative);
    return safeResult({ root: requested.displayPath, paths, truncated: walked.truncated });
  }

  async grep(input, context) {
    this.ensureWorker(context);
    const requested = await this.pathRequest(context, input.path ?? ".", "read", "Search files for the current Brief");
    const root = requested.canonical;
    const expression = safeRegex(input.pattern, input.caseSensitive === false ? "i" : "");
    const walked = await walk(root, { maximum: 5000, maxDepth: 30, ignore: [".git", "node_modules"] });
    const matches = [];
    const limit = Math.min(input.limit ?? 500, 2000);
    for (const item of walked.items) {
      if (matches.length >= limit) break;
      const opened = await readRegularNoFollow(item.path, 2 * 1024 * 1024).catch(() => null);
      if (!opened) continue;
      const content = opened.content;
      if (content === null || content.includes("\0")) continue;
      const lines = content.split("\n");
      for (let index = 0; index < lines.length && matches.length < limit; index += 1) {
        expression.lastIndex = 0;
        if (expression.test(lines[index])) matches.push({ path: item.relative, line: index + 1, text: lines[index].slice(0, 2000) });
      }
    }
    return safeResult({ root: requested.displayPath, matches, truncated: matches.length >= limit });
  }

  async bash(input, context) {
    this.ensureWorker(context);
    invariant(context.permission.allowShell, "PERMISSION_DENIED", "Shell is not enabled in this permission snapshot");
    const command = typeof input.command === "string" ? input.command : "";
    invariant(command.trim(), "VALIDATION_FAILED", "bash.command must not be empty");
    const decision = this.permissions.decideCommand(command);
    if (decision.decision !== "ALLOW") throw new PiWorkError("PERMISSION_DENIED", "Command contains a hard-denied executable", { details: decision });
    const requested = await this.pathRequest(context, input.cwd ?? context.permission.workspace, "read", "Use a Shell working directory");
    const cwd = requested.canonical;
    const temporary = requested.runTemporary;
    const result = await this.sandbox.run(["/bin/bash", "-lc", command], {
      workspace: context.permission.workspace,
      workspaceWritable: context.permission.writableRoots.some((root) => resolve(root) === resolve(context.permission.workspace)),
      cwd,
      temporary,
      // A network namespace is binary; enabling it would turn a hostname
      // allowlist into unrestricted raw network access. HTTP(S) access stays in
      // the brokered web/browser tools until a kernel-enforced egress backend is
      // available.
      network: false,
      runtimePaths: [dirname(process.execPath)],
      path: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      timeoutMs: Math.min(input.timeoutMs ?? this.config.sandbox.limits.commandTimeoutMs, this.config.sandbox.limits.commandTimeoutMs),
      maxOutputBytes: Math.max(this.config.context.objectizeToolOutputAfterBytes * 2, 1024 * 1024),
      signal: context.signal,
      limits: this.config.sandbox.limits,
      cleanupTemporary: false,
    });
    let contextRefId = null;
    const combined = `stdout:\n${result.stdout}\n\nstderr:\n${result.stderr}`;
    if (Buffer.byteLength(combined) > this.config.context.objectizeToolOutputAfterBytes || result.truncated) {
      const ref = await this.store.createContext(context.goalId, {
        workItemId: context.workItemId,
        sessionId: context.sessionId,
        kind: "COMMAND_OUTPUT",
        title: `Shell output: ${command.slice(0, 120)}`,
        summary: `exit=${result.exitCode}, timedOut=${result.timedOut}, output=${Buffer.byteLength(combined)} bytes`,
        content: combined,
        source: { commandHash: sha256(command), toolCallId: context.toolCallId },
      });
      contextRefId = ref.id;
    }
    return safeResult({ ...result, stdout: result.stdout.slice(0, this.config.context.objectizeToolOutputAfterBytes), stderr: result.stderr.slice(0, this.config.context.objectizeToolOutputAfterBytes), contextRefId });
  }

  async allowedNetworkTarget(url, context, reason = "Fetch public web content for the current Brief") {
    let parsed;
    try { parsed = new URL(url); } catch { throw new PiWorkError("VALIDATION_FAILED", "Invalid URL"); }
    invariant(["http:", "https:"].includes(parsed.protocol), "PERMISSION_DENIED", "Only HTTP(S) URLs are allowed");
    invariant(!parsed.username && !parsed.password, "PERMISSION_DENIED", "Credentials in URLs are forbidden");
    const hostname = normalizeHostname(parsed.hostname);
    const allowed = context.permission.network.domains.some((domain) => hostnameMatches(hostname, domain));
    if (!allowed) {
      const approval = await this.store.requestApproval({
        goalId: context.goalId,
        workItemId: context.workItemId,
        runId: context.runId,
        type: "network",
        reason,
        requestedScope: { domain: hostname, protocol: parsed.protocol, action: "fetch" },
        proposedAction: `Fetch bounded HTTP(S) content from ${hostname}`,
      });
      throw new PiWorkError("APPROVAL_REQUIRED", `Network domain is not in this Work Item allowlist: ${hostname}`, { details: { approvalId: approval.id, action: `network ${hostname}` } });
    }
    let addresses;
    try { addresses = await lookup(hostname, { all: true, verbatim: true }); }
    catch (error) { throw new PiWorkError("VALIDATION_FAILED", `DNS resolution failed for ${hostname}`, { cause: error, retryable: true }); }
    invariant(addresses.length > 0, "VALIDATION_FAILED", `DNS returned no addresses for ${hostname}`);
    if (addresses.some((entry) => privateAddress(entry.address))) {
      const explicitlyApproved = context.permission.grants.some((grant) => {
        const scope = grant.requestedScope ?? {};
        return grant.type === "network" && scope.domain === hostname && scope.action === "fetch" && (!scope.protocol || scope.protocol === parsed.protocol) && (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now());
      });
      if (!explicitlyApproved) {
        const approval = await this.store.requestApproval({
          goalId: context.goalId,
          workItemId: context.workItemId,
          runId: context.runId,
          type: "network",
          reason: `Private or loopback HTTP target requires explicit user approval: ${hostname}`,
          requestedScope: { domain: hostname, protocol: parsed.protocol, action: "fetch" },
          risk: "high",
          proposedAction: `Connect to the exact private HTTP(S) hostname ${hostname}`,
        });
        throw new PiWorkError("APPROVAL_REQUIRED", `Private or loopback network target requires Approval: ${hostname}`, { details: { approvalId: approval.id, action: `network ${hostname}` } });
      }
    }
    return { url: parsed, endpoint: addresses[0] };
  }

  async webFetch(input, context) {
    this.ensureWorker(context);
    const redirectCount = Number(input._redirectCount ?? 0);
    invariant(redirectCount <= 5, "VALIDATION_FAILED", "Too many HTTP redirects");
    const target = await this.allowedNetworkTarget(input.url, context);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(input.timeoutMs ?? 15000, 30000));
    const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
    try {
      const response = await requestPinned(target.url, target.endpoint, { signal, maxBytes: 2 * 1024 * 1024 });
      invariant(response.status >= 200 && response.status < 400, "VALIDATION_FAILED", `HTTP request failed with status ${response.status}`);
      if (response.status >= 300) {
        const location = response.headers.location;
        invariant(location, "VALIDATION_FAILED", "Redirect has no Location header");
        const nextUrl = new URL(location, target.url).href;
        await this.allowedNetworkTarget(nextUrl, context, `Follow a web redirect from ${target.url.hostname}`);
        return this.webFetch({ ...input, url: nextUrl, _redirectCount: redirectCount + 1 }, context);
      }
      const contentLength = Number(response.headers["content-length"] ?? 0);
      invariant(!contentLength || contentLength <= 2 * 1024 * 1024, "VALIDATION_FAILED", "Remote content is too large");
      const body = response.body;
      invariant(body.length <= 2 * 1024 * 1024, "VALIDATION_FAILED", "Remote content is too large");
      const text = body.toString("utf8");
      const ref = await this.store.createContext(context.goalId, { workItemId: context.workItemId, sessionId: context.sessionId, kind: "RESEARCH", title: target.url.href, summary: `HTTP ${response.status}; ${body.length} bytes of untrusted external content`, content: text, source: { url: target.url.href }, trustLevel: "untrusted-external" });
      return safeResult({ url: target.url.href, status: response.status, mediaType: response.headers["content-type"] ?? null, content: text.slice(0, this.config.context.objectizeToolOutputAfterBytes), truncated: text.length > this.config.context.objectizeToolOutputAfterBytes, contextRefId: ref.id });
    } finally {
      clearTimeout(timer);
    }
  }

  async webSearch(input, context) {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    invariant(query, "VALIDATION_FAILED", "Search query must not be empty");
    const endpoint = input.endpoint ?? "https://html.duckduckgo.com/html/";
    const url = new URL(endpoint);
    url.searchParams.set("q", query);
    const result = await this.webFetch({ url: url.href }, context);
    return { ...result, query };
  }

  async approvalRequest(input, context) {
    this.ensureWorker(context);
    return this.store.requestApproval({ ...input, goalId: context.goalId, workItemId: context.workItemId, runId: context.runId });
  }

  async contextList(input, context) { return safeResult({ items: await this.store.listContexts(context.goalId, input) }); }
  async contextSearch(input, context) { return safeResult({ items: await this.store.searchContexts(context.goalId, input.query, input) }); }
  async contextInfo(input, context) {
    const metadata = await this.store.readContext(input.contextId);
    invariant(metadata.goalId === context.goalId, "PERMISSION_DENIED", "Context belongs to another Goal");
    return safeResult({ context: metadata });
  }
  async contextOpen(input, context) { return safeResult(await this.store.readContextContent(input.contextId, input.offset ?? 0, input.maxBytes ?? 65536, context.goalId)); }

  async processStart(input, context) {
    this.ensureWorker(context);
    invariant(context.permission.allowManagedProcessStart, "PERMISSION_DENIED", "This Brief does not authorize Managed Process start");
    invariant(this.processManager, "INTERNAL_ERROR", "Managed Process Manager is unavailable");
    return safeResult({ process: await this.processManager.start(input, context) });
  }
  async processStatus(_input, context) { return safeResult(await this.store.processSlot()); }
  async processLog(input, context) {
    invariant(this.processManager, "INTERNAL_ERROR", "Managed Process Manager is unavailable");
    return safeResult(await this.processManager.log(input, context));
  }
  async processStop(input, context) {
    invariant(context.role === "SUPERVISOR", "PERMISSION_DENIED", "Workers cannot stop Managed Processes");
    return safeResult({ process: await this.processManager.stop(input.reason, { actor: "SUPERVISOR", ...context }) });
  }

  async browserNavigate(input, context) { this.ensureWorker(context); return safeResult(await this.browserRequired(context).navigate(input.url, context)); }
  async browserStructure(_input, context) { this.ensureWorker(context); return safeResult(await this.browserRequired(context).structure(context)); }
  async browserScreenshot(input, context) { this.ensureWorker(context); return safeResult(await this.browserRequired(context).screenshot(input, context)); }
  async browserClick(input, context) { this.ensureWorker(context); return safeResult(await this.browserRequired(context).click(input, context)); }
  async browserInput(input, context) { this.ensureWorker(context); return safeResult(await this.browserRequired(context).input(input, context)); }
  browserRequired(context) {
    invariant(context.permission.allowBrowser && this.browser, "PERMISSION_DENIED", "Browser is unavailable in this Work Item");
    return this.browser;
  }

  auditInput(name, input) {
    if (["write", "edit", "browser_input"].includes(name)) return { ...input, content: undefined, oldText: undefined, newText: undefined, value: input.value ? `<redacted:${String(input.value).length}>` : undefined };
    if (name === "bash") return { commandHash: sha256(input.command ?? ""), cwd: input.cwd ?? null };
    return input;
  }

  resultSummary(result) {
    if (!result || typeof result !== "object") return String(result).slice(0, 500);
    return Object.fromEntries(Object.entries(result).filter(([key, value]) => !["content", "stdout", "stderr", "data"].includes(key) && typeof value !== "object").slice(0, 20));
  }
}

export { safeRegex, walk };
