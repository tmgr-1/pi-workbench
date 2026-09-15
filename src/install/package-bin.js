import { lstat, readlink, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export async function checkPackageBin(prefix, { removeResidual = false } = {}) {
  const path = join(prefix, "bin", "pi-work");
  const metadata = await lstat(path).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (!metadata) return { path, removed: false };
  if (!metadata.isSymbolicLink()) throw new Error(`Refusing to modify an unowned non-symlink executable: ${path}`);
  const target = await readlink(path);
  const expected = join(prefix, "lib", "node_modules", "pi-workbench", "bin", "pi-work.js");
  if (resolve(dirname(path), target) !== expected) throw new Error(`Refusing to modify a pi-work link owned by another installation: ${path}`);
  if (removeResidual) {
    // Compare the exact link again immediately before unlinking, including
    // dangling links, rather than following it with access()/realpath().
    if (await readlink(path) !== target) throw new Error(`pi-work link changed during uninstall: ${path}`);
    await unlink(path);
  }
  return { path, removed: removeResidual };
}
