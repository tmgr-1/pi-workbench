// Trusted runner, launched only inside a network-disabled Workbench sandbox.
// The local HTTP bridge can reach one controller-owned Unix socket, whose
// handler validates every method, repository endpoint, redirect and DNS result.
import { createServer, request } from "node:http";
import { readFile, mkdir, readdir, lstat, copyFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";

const spec = JSON.parse(await readFile(process.argv[2], "utf8"));
const environment = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" };
const safeConfig = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "credential.helper=", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "-c", "protocol.http.allow=always", "-c", "http.proxy=", "-c", "http.followRedirects=false", "-c", "protocol.version=0", "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false", "-c", "gc.auto=0"];
function git(args, cwd = "/tmp") {
  return new Promise((resolvePromise, reject) => {
    const limits = [`--nproc=${spec.limits.maxProcesses}`, `--as=${spec.limits.maxMemoryMb * 1024 * 1024}`, `--fsize=${spec.maxBytes}`, "--core=0", "--", "/usr/bin/git"];
    const child = spawn("/usr/bin/prlimit", [...limits, ...safeConfig, ...args], { cwd, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { process.stdout.write(chunk); output += chunk; });
    child.stderr.on("data", chunk => process.stderr.write(chunk));
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolvePromise(output.trim()) : reject(new Error(`git ${args[0]} exited with ${code}`)));
  });
}
let copied = 0;
async function copyObjects(source, destination, depth = 0) {
  if (depth > 3) throw new Error("Unsupported Git object directory nesting");
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (depth === 0 && !/^(?:[a-f0-9]{2}|pack)$/.test(entry.name)) continue; // no alternates/info or hooks
    if (depth > 0 && !/^(?:[a-f0-9]{38}|pack-[a-f0-9]{40}\.(?:pack|idx|rev))$/.test(entry.name)) continue;
    const path = join(source, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) throw new Error("Symlinked Git objects are not supported");
    if (metadata.isDirectory()) await copyObjects(path, join(destination, entry.name), depth + 1);
    else if (metadata.isFile()) {
      copied += metadata.size;
      if (copied > spec.maxBytes) throw new Error("Local Git object snapshot exceeds git.maxTransferBytes");
      await copyFile(path, join(destination, entry.name));
    } else throw new Error("Git object must be a regular file");
  }
}
const sockets = new Set();
const bridge = createServer((incoming, outgoing) => {
  const upstream = request({ socketPath: "/tmp/relay.sock", path: incoming.url, method: incoming.method, headers: { "content-type": incoming.headers["content-type"] ?? "application/octet-stream" } }, response => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  upstream.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.on("error", () => upstream.destroy());
  incoming.pipe(upstream);
});
bridge.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
async function closeBridge() {
  for (const socket of sockets) socket.destroy();
  if (bridge.listening) await new Promise(resolvePromise => bridge.close(resolvePromise));
}
async function finishTransfers() {
  await new Promise((resolvePromise, reject) => {
    const done = request({ socketPath: "/tmp/relay.sock", path: "/finish", method: "POST" }, response => { response.resume(); response.once("end", resolvePromise); });
    done.once("error", reject);
    done.end();
  });
  await closeBridge();
}
try {
  await new Promise((resolvePromise, reject) => { bridge.once("error", reject); bridge.listen(0, "127.0.0.1", resolvePromise); });
  const remote = `http://127.0.0.1:${bridge.address().port}/repo`;
  const stage = "/tmp/stage.git";
  await git(["init", "--bare", "--template=", stage]);
  if (spec.operation === "push") {
    await copyObjects(join(spec.directory, ".git", "objects"), join(stage, "objects"));
    await git(["--git-dir", stage, "cat-file", "-e", `${spec.commit}^{commit}`]);
    // No force, delete, mirror, tags or arbitrary refspecs. The exact approved
    // commit is used even if the local branch changes while awaiting Approval.
    await git(["--git-dir", stage, "push", "--no-verify", remote, `${spec.commit}:refs/heads/${spec.branch}`]);
    await finishTransfers();
  } else {
    // Resolve only the exact allowed names. Never silently choose a branch
    // when a tag has the same name (or fall back to a different revision).
    const advertised = await git(["ls-remote", "--refs", remote, ...spec.reference.candidates]);
    const refs = advertised.split("\n").filter(Boolean).map(line => line.split("\t")).filter(([sha, ref]) => /^[a-f0-9]{40}$/.test(sha) && spec.reference.candidates.includes(ref));
    if (refs.length !== 1) throw new Error(refs.length ? "Ambiguous branch/tag name; specify refs/heads/<name> or refs/tags/<name> and obtain its exact Approval" : "The requested branch/tag does not exist");
    const selected = refs[0][1];
    const isTag = selected.startsWith("refs/tags/");
    await git(["--git-dir", stage, "fetch", "--no-tags", "--no-recurse-submodules", remote, `${selected}:refs/pi-work/selected`]);
    const commit = await git(["--git-dir", stage, "rev-parse", "--verify", "refs/pi-work/selected^{commit}"]);
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("The requested reference does not resolve to a SHA-1 commit");
    if (spec.commit && commit !== spec.commit) throw new Error(`Approved commit mismatch: expected ${spec.commit}, received ${commit}; workspace not changed`);
    await finishTransfers(); // revoke the Unix relay before consulting workspace Git config
    if (spec.operation === "clone") {
      // Preserve annotated/lightweight tags; cloning a tag intentionally uses
      // detached HEAD. Branch clones retain their ordinary tracking setup.
      const object = await git(["--git-dir", stage, "rev-parse", "refs/pi-work/selected"]);
      await git(["--git-dir", stage, "update-ref", selected, object]);
      await mkdir(dirname(spec.directory), { recursive: true });
      await git(["clone", "--template=", "--no-local", "--single-branch", "--no-tags", "--branch", spec.reference.name, stage, spec.directory]);
      await git(["remote", "set-url", "origin", spec.repository], spec.directory);
    } else {
      if (spec.operation === "pull") {
        if (isTag || await git(["symbolic-ref", "HEAD"], spec.directory) !== selected) throw new Error("Pull requires the selected branch to be checked out");
        if (await git(["status", "--porcelain", "--untracked-files=normal"], spec.directory)) throw new Error("Pull requires a clean worktree; no local changes were overwritten");
      }
      // Fetch updates only FETCH_HEAD, not unrelated remotes or branches.
      await git(["fetch", "--no-tags", "--no-recurse-submodules", stage, commit], spec.directory);
      if (spec.operation === "pull") await git(["merge", "--ff-only", "FETCH_HEAD"], spec.directory);
    }
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally { await closeBridge(); }
