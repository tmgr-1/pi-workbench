import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import { PiWorkError, invariant } from "./errors.js";
import { atomicJson } from "./fs.js";

export const OWNERSHIP_MARKER = ".pi-workbench-owned.json";

function safeRoot(path) {
  invariant(typeof path === "string" && path.length > 0 && !/[\0\r\n]/.test(path), "VALIDATION_FAILED", "Owned directory path is invalid");
  const root = resolve(path);
  invariant(root !== parse(root).root && root !== resolve(homedir()), "VALIDATION_FAILED", `Refusing unsafe Pi Workbench directory: ${root}`);
  return root;
}

async function readMarker(root) {
  let handle;
  try {
    handle = await open(join(root, OWNERSHIP_MARKER), constants.O_RDONLY | constants.O_NOFOLLOW);
    const metadata = await handle.stat();
    invariant(metadata.isFile(), "VALIDATION_FAILED", `Ownership marker beneath ${root} is not a regular file`);
    return JSON.parse(await handle.readFile("utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (error instanceof SyntaxError) throw new PiWorkError("VALIDATION_FAILED", `Ownership marker beneath ${root} is invalid JSON`, { cause: error });
    throw error;
  } finally {
    await handle?.close();
  }
}

export async function verifyOwnedDirectory(path, kind) {
  const root = safeRoot(path);
  const metadata = await lstat(root).catch((error) => {
    if (error.code === "ENOENT") throw new PiWorkError("NOT_FOUND", `Owned directory does not exist: ${root}`);
    throw error;
  });
  invariant(metadata.isDirectory() && !metadata.isSymbolicLink(), "VALIDATION_FAILED", `Owned path must be a real directory: ${root}`);
  const canonical = await realpath(root);
  const marker = await readMarker(canonical);
  invariant(marker?.product === "pi-workbench" && marker.kind === kind && marker.schemaVersion === 1, "VALIDATION_FAILED", `Ownership marker does not match ${kind}: ${canonical}`);
  return { root: canonical, marker };
}

export async function claimOwnedDirectory(path, kind) {
  const root = safeRoot(path);
  let metadata = await lstat(root).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!metadata) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    metadata = await lstat(root);
  }
  invariant(metadata.isDirectory() && !metadata.isSymbolicLink(), "VALIDATION_FAILED", `Owned path must be a real directory: ${root}`);
  const canonical = await realpath(root);
  const marker = await readMarker(canonical);
  if (marker) {
    invariant(marker.product === "pi-workbench" && marker.kind === kind && marker.schemaVersion === 1, "VALIDATION_FAILED", `Refusing to use ${canonical}: ownership marker does not match ${kind}`);
    return { root: canonical, marker, created: false };
  }
  const entries = await readdir(canonical);
  invariant(entries.length === 0, "VALIDATION_FAILED", `Refusing to claim non-empty unowned directory: ${canonical}`);
  const value = { product: "pi-workbench", kind, schemaVersion: 1, createdAt: new Date().toISOString() };
  await atomicJson(join(canonical, OWNERSHIP_MARKER), value);
  return { root: canonical, marker: value, created: true };
}

