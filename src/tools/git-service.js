import { createServer } from "node:http";
import { constants } from "node:fs";
import { mkdtemp, lstat, open, realpath, rm } from "node:fs/promises";
import { dirname, join, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicJson, ensureDir } from "../core/fs.js";
import { invariant } from "../core/errors.js";
import { policyRequest } from "../network/http-client.js";
import { approvalFingerprint } from "../permissions/approval-grants.js";
import { gitRepository, gitBranch, gitReference, gitCommit } from "../permissions/git-policy.js";

export { gitRepository, gitBranch };

export function gitRequestPath(raw, method, operation) {
  const url = new URL(raw, "http://relay.invalid");
  const service = operation === "push" ? "git-receive-pack" : "git-upload-pack";
  const advertisement = method === "GET" && url.pathname === "/repo/info/refs" && url.search === `?service=${service}`;
  const exchange = method === "POST" && url.pathname === `/repo/${service}` && !url.search;
  invariant(advertisement || exchange, "PERMISSION_DENIED", "Git relay only permits the approved smart-HTTP protocol operation");
  return `${url.pathname.slice("/repo".length)}${url.search}`;
}

export class GitService {
  constructor(tools) { this.tools = tools; }

  async downloadCommit(scope, input, context) {
    if (input.commit !== undefined) return gitCommit(input.commit);
    // Older tools omitted commit even when the user approved a pinned SHA.
    // Reuse only an unambiguous, eligible pin in THIS frozen snapshot. Probing
    // must never consume a one-shot or acquire a later live permission.
    const fingerprint = approvalFingerprint("git.transfer", { ...scope, commit: null });
    const candidates = new Set();
    for (const grant of context.permission?.grants ?? []) {
      const pin = grant.requestedScope?.commit;
      if (grant.type !== "git.transfer" || typeof pin !== "string" || !/^[a-f0-9]{40}$/.test(pin)) continue;
      if (approvalFingerprint("git.transfer", { ...grant.requestedScope, commit: null }) !== fingerprint) continue;
      if (await this.tools.network.hasGrant({ ...context, approvalProbe: true }, "git.transfer", { ...scope, commit: pin })) candidates.add(pin);
    }
    invariant(candidates.size <= 1, "VALIDATION_FAILED", "Several approved commits match this Git operation; specify commit explicitly (or null to request an unpinned transfer)");
    return [...candidates][0] ?? null;
  }

  async execute(operation, input, context) {
    const { tools } = this;
    tools.ensureWorker(context);
    invariant(["clone", "fetch", "pull", "push"].includes(operation), "VALIDATION_FAILED", "Unknown Git operation");
    invariant(typeof input.directory === "string" && input.directory.length > 0, "VALIDATION_FAILED", "Git requires an explicit workspace directory");
    const repository = gitRepository(input.repository);
    const branch = gitBranch(input.branch);
    const reference = operation === "push" ? null : gitReference(branch, operation);
    if (operation !== "push" && input.commit !== undefined) gitCommit(input.commit);
    invariant(operation !== "push" || input.commit === undefined, "VALIDATION_FAILED", "Git push derives its approved commit from the selected local branch; do not supply commit");
    const path = await tools.pathRequest(context, input.directory, operation === "push" ? "read" : "write", `Git ${operation} at this directory`);
    // Unlike file tools, the Git sandbox mounts only this workspace. Do not
    // promise an outside-path grant that cannot safely be represented here.
    const workspace = await realpath(context.permission.workspace);
    const relation = relative(workspace, path.canonical);
    invariant(relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation), "PERMISSION_DENIED", "Git remote directory must be inside the Goal workspace");
    const existing = await lstat(path.canonical).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (operation === "clone") invariant(!existing, "REVISION_CONFLICT", "Git clone destination must not exist");
    else {
      invariant(existing?.isDirectory() && !existing.isSymbolicLink(), "PERMISSION_DENIED", "Git directory must be a regular workspace directory");
      const git = await lstat(join(path.canonical, ".git")).catch(() => null);
      invariant(git?.isDirectory() && !git.isSymbolicLink(), "PERMISSION_DENIED", "Git remote tools require a normal .git directory; linked worktrees, submodules and bare working repositories are not supported");
      const objects = await lstat(join(path.canonical, ".git", "objects")).catch(() => null);
      invariant(objects?.isDirectory() && !objects.isSymbolicLink(), "PERMISSION_DENIED", "Git object storage must be a normal directory");
    }
    let commit = null;
    if (operation === "push") {
      const probe = await tools.sandbox.run(["/usr/bin/git", "-C", path.canonical, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`], {
        workspace, workspaceWritable: false, cwd: workspace, temporary: path.runTemporary, cleanupTemporary: false, network: false,
        environmentOverrides: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" }, signal: context.signal,
      });
      invariant(probe.exitCode === 0 && /^[a-f0-9]{40}\s*$/.test(probe.stdout), "VALIDATION_FAILED", "Cannot resolve this local branch to a SHA-1 commit");
      commit = probe.stdout.trim();
    } else commit = await this.downloadCommit({ repository, operation, directory: path.canonical, branch }, input, context);
    const scope = { repository, operation, directory: path.canonical, branch, commit };
    await tools.network.target(repository, context);
    const type = operation === "push" ? "git.push" : "git.transfer";
    await tools.network.requireGrant(context, type, scope, operation === "push"
      ? `Push commit ${commit} and its reachable history from ${path.displayPath} to ${repository}, branch ${branch}. This changes the remote and may upload sensitive files from history; review the history before approving.`
      : `Download Git branch/tag ${branch}${commit ? ` pinned to commit ${commit}` : " (no commit pin)"} from ${repository} using ${operation} at ${path.displayPath}. No push, hooks or submodule downloads are authorized.`, operation === "push" ? "high" : "medium");
    const runTemporary = join(tools.config.paths.stateDir, "tmp", context.runId);
    await ensureDir(runTemporary);
    const temporary = await mkdtemp(join(runTemporary, "git-"));
    let temporaryHandle;
    const sockets = new Set();
    let policyError = null;
    let transfersClosed = false;
    let transferred = 0;
    const signal = AbortSignal.any([AbortSignal.timeout(tools.config.git.timeoutMs), ...(context.signal ? [context.signal] : [])]);
    const relay = createServer((request, response) => {
      (async () => {
        if (request.method === "POST" && request.url === "/finish") { transfersClosed = true; response.writeHead(204).end(); return; }
        invariant(!transfersClosed, "PERMISSION_DENIED", "Git relay is closed for workspace integration");
        const suffix = gitRequestPath(request.url, request.method, operation);
        const chunks = [];
        for await (const chunk of request) {
          transferred += chunk.length;
          invariant(transferred <= tools.config.git.maxTransferBytes, "VALIDATION_FAILED", "Git transfer exceeds git.maxTransferBytes");
          chunks.push(chunk);
        }
        const result = await policyRequest(tools.network, {
          url: `${repository}${suffix}`, method: request.method, body: Buffer.concat(chunks),
          headers: { "content-type": request.headers["content-type"] ?? "application/octet-stream", "git-protocol": "version=0" },
        }, context, {
          signal, targetOnly: true, maxBytes: tools.config.git.maxTransferBytes - transferred,
          onRedirect: async next => {
            const ending = suffix.split("?")[0];
            invariant(next.pathname.endsWith(ending) && next.search === new URL(`http://relay.invalid${suffix}`).search, "PERMISSION_DENIED", "Git redirect must preserve the smart-HTTP endpoint");
            const destination = gitRepository(`${next.origin}${next.pathname.slice(0, -ending.length)}`);
            // Approval of an alias does not silently authorize a different repo.
            await tools.network.requireGrant(context, type, { ...scope, repository: destination }, `Git ${operation} redirected to ${destination}; approve this repository with the same branch, directory and commit`);
          },
        });
        transferred += result.body.length;
        invariant(transferred <= tools.config.git.maxTransferBytes, "VALIDATION_FAILED", "Git transfer exceeds git.maxTransferBytes");
        response.writeHead(result.status, { "content-type": result.headers["content-type"] ?? "application/octet-stream" });
        response.end(result.body);
      })().catch(error => {
        policyError ??= error;
        if (!response.headersSent) response.writeHead(403);
        response.end("Pi Workbench Git policy denied this request");
      });
    });
    relay.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
    try {
      // Keep the Unix socket address short even for long configured state paths.
      // Its inode still lives in the owned Run directory, mounted as /tmp below.
      temporaryHandle = await open(temporary, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      await new Promise((resolvePromise, reject) => { relay.once("error", reject); relay.listen(`/proc/self/fd/${temporaryHandle.fd}/relay.sock`, resolvePromise); });
      await atomicJson(join(temporary, "operation.json"), { ...scope, reference, maxBytes: tools.config.git.maxTransferBytes, limits: tools.config.sandbox.limits });
      const runner = fileURLToPath(new URL("../../scripts/git-runner.mjs", import.meta.url));
      const node = await realpath(process.execPath);
      const result = await tools.sandbox.run([node, runner, "/tmp/operation.json"], {
        workspace, workspaceWritable: operation !== "push", cwd: workspace, temporary, cleanupTemporary: false,
        network: false, runtimePaths: [runner, dirname(node)], signal,
        environmentOverrides: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_SYSTEM: "/dev/null" },
        timeoutMs: tools.config.git.timeoutMs, maxOutputBytes: 128 * 1024,
      });
      if (policyError) throw policyError;
      invariant(result.exitCode === 0, "VALIDATION_FAILED", `Git ${operation} failed: ${result.stderr.slice(-4000) || result.stdout.slice(-4000)}`, { exitCode: result.exitCode });
      return { ok: true, operation, repository, directory: path.displayPath, branch, commit, transferredBytes: transferred, stdout: result.stdout, stderr: result.stderr };
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolvePromise => relay.close(resolvePromise));
      await temporaryHandle?.close();
      await rm(temporary, { recursive: true, force: true });
    }
  }
}
