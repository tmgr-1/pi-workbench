import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { open, readdir, lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { atomicWrite, ensureDir, sha256 } from "../core/fs.js";
import { PermissionBroker } from "../permissions/permission-broker.js";
import { NetworkPolicy, urlScope, scopeHash } from "../permissions/network-policy.js";
import { attachmentResponse, policyRequest } from "../network/http-client.js";
import { GitService } from "./git-service.js";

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
    await options.authorizeDirectory?.(directory);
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

export class ToolService {
  constructor(config, store, sandbox, browser = null, processManager = null) {
    this.config = config;
    this.store = store;
    this.sandbox = sandbox;
    this.browser = browser;
    this.processManager = processManager;
    this.permissions = new PermissionBroker(config, store);
    this.network = browser?.network ?? new NetworkPolicy(config, store);
    this.git = new GitService(this);
  }

  async execute(name, input, context) {
    context = { ...context, approvalUse: { id: randomUUID(), toolName: name, active: true, grants: new Map() } };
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
    } finally {
      context.approvalUse.active = false;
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
      web_download: this.webDownload.bind(this),
      ...Object.fromEntries(["clone", "fetch", "pull", "push"].map(operation => [`git_${operation}`, (input, context) => this.git.execute(operation, input, context)])),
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
    const walked = await walk(root, { maximum: Math.min(input.limit ?? 2000, 5000), maxDepth: Math.min(input.maxDepth ?? 20, 50), ignore: [".git", "node_modules"], authorizeDirectory: directory => this.permissions.requirePath(requested.scoped, directory, "read", "Traverse this exact directory for find") });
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
    const walked = await walk(root, { maximum: 5000, maxDepth: 30, ignore: [".git", "node_modules"], authorizeDirectory: directory => this.permissions.requirePath(requested.scoped, directory, "read", "Traverse this exact directory for grep") });
    const matches = [];
    const limit = Math.min(input.limit ?? 500, 2000);
    for (const item of walked.items) {
      if (matches.length >= limit) break;
      const canonical = await this.permissions.requirePath(requested.scoped, item.path, "read", "Read this exact file for grep");
      const opened = await readRegularNoFollow(canonical, 2 * 1024 * 1024).catch(() => null);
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

  async allowedNetworkTarget(url, context) { return this.network.target(url, context); }

  async webInput(input, context) {
    this.ensureWorker(context);
    const method = String(input.method ?? "GET").toUpperCase();
    invariant(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"].includes(method), "VALIDATION_FAILED", "Unsupported HTTP method");
    invariant(["read", "external-change"].includes(input.effect ?? "read"), "VALIDATION_FAILED", "effect must be read or external-change");
    const headers = {};
    invariant(!input.headers || typeof input.headers === "object" && !Array.isArray(input.headers), "VALIDATION_FAILED", "headers must be an object");
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      invariant(/^[A-Za-z0-9-]+$/.test(key) && typeof value === "string" && !/[\r\n]/.test(value), "VALIDATION_FAILED", "Invalid HTTP header");
      invariant(!/^(host|connection|content-length|transfer-encoding|proxy-.*|upgrade|te|trailer)$/i.test(key), "PERMISSION_DENIED", "Transport-controlled header is forbidden");
      headers[key.toLowerCase()] = value;
    }
    let body = input.body === undefined ? "" : typeof input.body === "string" ? input.body : JSON.stringify(input.body);
    invariant(input.sourcePaths === undefined || Array.isArray(input.sourcePaths) && input.sourcePaths.every(path => typeof path === "string"), "VALIDATION_FAILED", "sourcePaths must be an array of paths");
    const sourcePaths = [...(input.sourcePaths ?? [])];
    if (input.bodyPath) {
      invariant(input.body === undefined, "VALIDATION_FAILED", "Specify body or bodyPath, not both");
      const requested = await this.pathRequest(context, input.bodyPath, "read", "Read the HTTP request body");
      body = (await readRegularNoFollow(requested.canonical, this.config.web?.maxRequestBytes ?? TEXT_LIMIT)).content;
      sourcePaths.push(requested.displayPath);
    }
    invariant(!["GET", "HEAD"].includes(method) || !body, "VALIDATION_FAILED", "GET and HEAD cannot carry a request body");
    invariant(Buffer.byteLength(body) <= (this.config.web?.maxRequestBytes ?? TEXT_LIMIT), "VALIDATION_FAILED", "Request body is too large");
    if (body && !headers["content-type"]) headers["content-type"] = typeof input.body === "object" ? "application/json" : "text/plain; charset=utf-8";
    return { url: input.url, method, headers, body, effect: input.effect ?? "read", sensitive: input.sensitive === true, sourcePaths };
  }

  async webFetch(input, context) {
    const request = await this.webInput(input, context);
    const timeout = Math.max(1, Math.min(Number(input.timeoutMs) || this.config.web?.timeoutMs || 30000, this.config.web?.timeoutMs || 30000));
    const signal = AbortSignal.any([AbortSignal.timeout(timeout), ...(context.signal ? [context.signal] : [])]);
    const response = await policyRequest(this.network, request, context, {
      signal, maxBytes: this.config.web?.maxResponseBytes ?? 2 * TEXT_LIMIT,
      onResponse: result => {
        invariant(result.status >= 200 && result.status < 300, "VALIDATION_FAILED", `HTTP request failed with status ${result.status}`);
        invariant(request.method === "HEAD" || !attachmentResponse(result.headers), "PERMISSION_DENIED", "This response is a file download. Use web_download with an explicit destination and obtain download Approval.");
      },
    });
    const text = response.body.toString("utf8");
    invariant(!response.body.includes(0) && Buffer.from(text).equals(response.body), "PERMISSION_DENIED", "This response is not UTF-8 text. Use web_download with an explicit destination and obtain download Approval.");
    const ref = await this.store.createContext(context.goalId, { workItemId: context.workItemId, sessionId: context.sessionId, kind: "RESEARCH", title: new URL(response.url).origin, summary: `HTTP ${response.status}; ${response.body.length} bytes of untrusted external content`, content: text, source: urlScope(response.url), trustLevel: "untrusted-external" });
    const limit = this.config.context.objectizeToolOutputAfterBytes;
    return safeResult({ url: response.url, status: response.status, mediaType: response.headers["content-type"] ?? null, content: text.slice(0, limit), truncated: text.length > limit, contextRefId: ref.id });
  }

  async webDownload(input, context) {
    const request = await this.webInput({ ...input, method: "GET" }, context);
    invariant(typeof input.path === "string" && input.path.length > 0, "VALIDATION_FAILED", "A download destination path is required");
    const destination = await this.pathRequest(context, input.path, "write", "Save the downloaded file at the exact destination");
    invariant(!await lstat(destination.canonical).catch(error => { if (error.code === "ENOENT") return null; throw error; }), "REVISION_CONFLICT", "Download destination already exists; files are never overwritten");
    const signal = AbortSignal.any([AbortSignal.timeout(this.config.web?.timeoutMs ?? 30000), ...(context.signal ? [context.signal] : [])]);
    const result = await policyRequest(this.network, request, context, {
      signal, maxBytes: this.config.web?.maxDownloadBytes ?? 100 * TEXT_LIMIT,
      onResponse: async response => {
        invariant(response.status >= 200 && response.status < 300, "VALIDATION_FAILED", `HTTP request failed with status ${response.status}`);
        await this.network.requireGrant(context, "web.download", { ...urlScope(response.url), destination: destination.canonical }, `Download from ${new URL(response.url).origin} to ${destination.displayPath}; the grant binds the final URL and does not authorize execution.`, "medium");
      },
    });
    await ensureDir(dirname(destination.canonical));
    invariant(await realpath(dirname(destination.canonical)) === dirname(destination.canonical), "PERMISSION_DENIED", "Download parent directory changed");
    const handle = await open(destination.canonical, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(result.body); await handle.sync(); } finally { await handle.close(); }
    return safeResult({ path: destination.displayPath, bytesWritten: result.body.length, sha256: sha256(result.body), source: urlScope(result.url) });
  }

  async webSearch(input, context) {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    invariant(query, "VALIDATION_FAILED", "Search query must not be empty");
    const endpoint = input.endpoint ?? "https://html.duckduckgo.com/html/";
    const url = new URL(endpoint);
    url.searchParams.set("q", query);
    const result = await this.webFetch({ url: url.href, sensitive: input.sensitive, sourcePaths: input.sourcePaths }, context);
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
    if (/web|browser_navigate|git_/.test(name)) return { requestSha256: scopeHash(input), method: input.method ?? "GET", effect: input.effect ?? null };
    if (["write", "edit", "browser_input"].includes(name)) return { ...input, content: undefined, oldText: undefined, newText: undefined, value: input.value ? `<redacted:${String(input.value).length}>` : undefined };
    if (name === "bash") return { commandHash: sha256(input.command ?? ""), cwd: input.cwd ?? null };
    return input;
  }

  resultSummary(result) {
    if (!result || typeof result !== "object") return String(result).slice(0, 500);
    return Object.fromEntries(Object.entries(result).filter(([key, value]) => !["content", "stdout", "stderr", "data", "url", "query"].includes(key) && typeof value !== "object").slice(0, 20));
  }
}

export { safeRegex, walk };
