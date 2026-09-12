import {
  appendFile,
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { PiWorkError } from "./errors.js";

export async function ensureDir(path, mode = 0o700) {
  await mkdir(path, { recursive: true, mode });
  try {
    await chmod(path, mode);
  } catch (error) {
    if (error.code !== "EPERM") throw error;
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function sha256File(path) {
  return sha256(await readFile(path));
}

async function syncDirectory(path) {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
  } finally {
    await handle?.close();
  }
}

export async function atomicWrite(path, content, options = {}) {
  const parent = dirname(path);
  await ensureDir(parent, options.directoryMode ?? 0o700);
  const canonicalParent = await realpath(parent);
  const destination = join(canonicalParent, basename(path));
  const suffix = randomBytes(8).toString("hex");
  const temporary = join(canonicalParent, `.${basename(path)}.${process.pid}.${suffix}.tmp`);
  let handle;
  try {
    handle = await open(temporary, "wx", options.mode ?? 0o600);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = null;
    if (await realpath(parent) !== canonicalParent) {
      throw new PiWorkError("REVISION_CONFLICT", `Destination directory changed while writing: ${parent}`);
    }
    await rename(temporary, destination);
    await syncDirectory(canonicalParent);
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function atomicJson(path, value, options = {}) {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  await atomicWrite(path, serialized, options);
  return sha256(serialized);
}

export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && arguments.length > 1) return fallback;
    if (error instanceof SyntaxError) {
      throw new PiWorkError("INTERNAL_ERROR", `Invalid JSON state: ${path}`, {
        cause: error,
        details: { path },
      });
    }
    throw error;
  }
}

export async function appendJsonLine(path, value) {
  await ensureDir(dirname(path));
  const handle = await open(path, "a", 0o600);
  try {
    await handle.write(`${JSON.stringify(value)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function repairJsonLines(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { repaired: false, lines: 0 };
    throw error;
  }
  const lines = raw.split("\n");
  const complete = [];
  let repaired = false;
  for (const line of lines) {
    if (!line) continue;
    try {
      JSON.parse(line);
      complete.push(line);
    } catch {
      repaired = true;
      break;
    }
  }
  const canonical = complete.length ? `${complete.join("\n")}\n` : "";
  if (repaired || canonical !== raw) await atomicWrite(path, canonical);
  return { repaired, lines: complete.length };
}

export async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export class DirectoryLock {
  constructor(path) {
    this.path = path;
    this.held = false;
    this.ownerId = randomBytes(16).toString("hex");
  }

  async acquire(options = {}) {
    const timeoutMs = options.timeoutMs ?? 5000;
    const staleMs = options.staleMs ?? 30000;
    const started = Date.now();
    await ensureDir(dirname(this.path));
    while (true) {
      try {
        await mkdir(this.path, { mode: 0o700 });
        try {
          await atomicJson(join(this.path, "owner.json"), {
            id: this.ownerId,
            pid: process.pid,
            acquiredAt: new Date().toISOString(),
          });
        } catch (error) {
          await rm(this.path, { recursive: true, force: true });
          throw error;
        }
        this.held = true;
        return this;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const owner = await readJson(join(this.path, "owner.json"), null);
        const lockMetadata = await stat(this.path).catch(() => null);
        if (!lockMetadata) continue;
        const age = owner?.acquiredAt ? Date.now() - Date.parse(owner.acquiredAt) : Date.now() - lockMetadata.mtimeMs;
        let alive = false;
        if (Number.isInteger(owner?.pid)) {
          try {
            process.kill(owner.pid, 0);
            alive = true;
          } catch (probeError) {
            alive = probeError.code === "EPERM";
          }
        }
        const effectiveStaleMs = owner ? staleMs : Math.max(staleMs, 1000);
        if (!alive && age > effectiveStaleMs) {
          await rm(this.path, { recursive: true, force: true });
          continue;
        }
        if (Date.now() - started >= timeoutMs) {
          throw new PiWorkError("REVISION_CONFLICT", "State lock is occupied", {
            retryable: true,
            details: { lockPath: this.path, owner },
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }

  async release() {
    if (!this.held) return;
    this.held = false;
    const owner = await readJson(join(this.path, "owner.json"), null);
    if (owner?.id === this.ownerId) await rm(this.path, { recursive: true, force: true });
  }

  static async with(path, callback, options) {
    const lock = await new DirectoryLock(path).acquire(options);
    try {
      return await callback();
    } finally {
      await lock.release();
    }
  }
}
