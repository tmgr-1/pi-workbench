import { constants } from "node:fs";
import { access, lstat, open, readFile, readdir, readlink, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { invariant } from "./errors.js";

export function containsPath(root, path) {
  const rel = relative(root, path);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function optionalStat(path) {
  return lstat(path).catch(error => { if (error.code === "ENOENT") return null; throw error; });
}

// Never resolve a deletion target through a symlink, including a missing target's
// ancestors. Links *inside* a target are unlinked, never followed.
export async function assertRealPath(path) {
  invariant(isAbsolute(path) && resolve(path) === path, "GOAL_DELETE_UNSAFE", "Cleanup path is not canonical", { details: { path } });
  let cursor = path;
  while (cursor !== dirname(cursor)) {
    const info = await optionalStat(cursor);
    invariant(!info?.isSymbolicLink(), "GOAL_DELETE_UNSAFE", "Cleanup path was replaced by a symbolic link", { details: { path: cursor } });
    cursor = dirname(cursor);
  }
}

export async function mountPoints() {
  const source = await readFile("/proc/self/mountinfo", "utf8");
  return source.trim().split("\n").map(line => line.split(" ")[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))));
}

export async function inspectRemoval(path, mounts) {
  mounts ??= await mountPoints();
  await assertRealPath(path);
  const info = await optionalStat(path);
  if (!info) return { path, identity: null };
  invariant(info.isDirectory(), "GOAL_DELETE_UNSAFE", "Cleanup target is not a directory", { details: { path } });
  invariant(!mounts.some(mount => containsPath(path, mount)), "GOAL_DELETE_UNSAFE", "Cleanup target contains a mount point; unmount it before deleting", { details: { path } });
  await access(dirname(path), constants.W_OK | constants.X_OK);
  async function visit(directory) {
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = `${directory}/${entry.name}`;
      const current = await lstat(child);
      invariant(current.isDirectory() && current.dev === info.dev, "GOAL_DELETE_UNSAFE", "Cleanup tree changed or crosses a filesystem boundary", { details: { path: child } });
      await visit(child);
    }
  }
  await visit(path);
  return { path, identity: { dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs } };
}

export async function removeInspected(target) {
  const current = await inspectRemoval(target.path);
  if (!current.identity) return;
  invariant(target.identity && current.identity.dev === target.identity.dev && current.identity.ino === target.identity.ino && current.identity.birthtimeMs === target.identity.birthtimeMs,
    "GOAL_DELETE_UNSAFE", "Cleanup target was replaced after inspection; refusing to delete new content", { details: { path: target.path } });
  // Anchor traversal to open directory descriptors, not pathname strings. An
  // ancestor renamed/replaced with a link cannot redirect a recursive removal.
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const mountId = async handle => (await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8")).match(/^mnt_id:\s*(\d+)$/m)?.[1];
  const same = (left, right) => left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs;
  async function removeAt(parent, name, expected) {
    const path = `/proc/self/fd/${parent.fd}/${name}`;
    const handle = await open(path, flags);
    try {
      invariant(same(await handle.stat(), expected), "GOAL_DELETE_UNSAFE", "Directory changed during cleanup");
      const parentMount = await mountId(parent), childMount = await mountId(handle);
      invariant(parentMount && parentMount === childMount, "GOAL_DELETE_UNSAFE", "A mount appeared during cleanup");
      for (const entry of await readdir(`/proc/self/fd/${handle.fd}`, { withFileTypes: true })) {
        const child = `/proc/self/fd/${handle.fd}/${entry.name}`;
        const info = await lstat(child);
        if (info.isDirectory()) await removeAt(handle, entry.name, info);
        else await unlink(child); // Includes symlinks; never follows their targets.
      }
      invariant(same(await lstat(path), expected), "GOAL_DELETE_UNSAFE", "Directory moved during cleanup");
      await rmdir(path);
    } finally { await handle.close(); }
  }
  const parent = await open(dirname(target.path), flags);
  try { await removeAt(parent, basename(target.path), target.identity); }
  finally { await parent.close(); }
}

// Foreign terminals, Pi sessions, and other services are not ours to stop.
export async function assertNoDirectoryUsers(paths) {
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    let cwd;
    try { cwd = await readlink(`/proc/${name}/cwd`); }
    catch (error) { if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) continue; throw error; }
    invariant(!paths.some(path => containsPath(path, cwd)), "GOAL_DELETE_BUSY", "A process still uses this Goal's directories; close it before deleting", { details: { pid: Number(name), cwd } });
    // Interactive Pi may use a session directory while cwd is elsewhere.
    const command = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
    const args = command.split("\0");
    invariant(!args.some(arg => isAbsolute(arg) && paths.some(path => containsPath(path, arg))), "GOAL_DELETE_BUSY", "A process still references this Goal's directories; close it before deleting", { details: { pid: Number(name) } });
    const descriptors = await readdir(`/proc/${name}/fd`).catch(error => { if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) return []; throw error; });
    for (const descriptor of descriptors) {
      const target = await readlink(`/proc/${name}/fd/${descriptor}`).catch(() => "");
      invariant(!paths.some(path => containsPath(path, target)), "GOAL_DELETE_BUSY", "A process still has a file open inside this Goal; close it before deleting", { details: { pid: Number(name), path: target } });
    }
  }
}

export async function assertProcessGroupExited(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return;
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const raw = await readFile(`/proc/${name}/stat`, "utf8").catch(error => { if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) return ""; throw error; });
    if (!raw) continue;
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    invariant(Number(fields[2]) !== pgid || ["Z", "X"].includes(fields[0]), "GOAL_DELETE_BUSY", "Managed Process group still has a live descendant; deletion is refused", { details: { pid: Number(name), pgid } });
  }
}
