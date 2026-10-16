import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MAX_TAIL_BYTES = 1024 * 1024;

export async function readConsoleLog(config, options = {}) {
  const limit = options.limit ?? 200;
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer");
  const path = join(config.paths.stateDir, "logs", "serve.log");
  const destination = options.output ?? process.stdout;
  const write = async value => { if (value.length && !destination.write(value)) await once(destination, "drain"); };
  const abort = new AbortController();
  const interrupted = () => abort.abort();
  let handle;
  try {
    try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) {
      if (error.code === "ENOENT") throw new Error(`No background console log at ${path}; start 'pi-work serve' first. Foreground output is written directly to its terminal.`);
      throw error;
    }
    let metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error("Console log must be a regular file");
    let position = metadata.size;
    const start = Math.max(0, position - MAX_TAIL_BYTES);
    const tail = Buffer.alloc(position - start);
    const { bytesRead } = await handle.read(tail, 0, tail.length, start);
    let text = tail.subarray(0, bytesRead).toString("utf8");
    if (start > 0) {
      text = text.slice(text.indexOf("\n") + 1);
      await write("[Console history is limited to the last 1 MiB.]\n");
    }
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.length) await write(`${lines.slice(-limit).join("\n")}${text.endsWith("\n") ? "\n" : ""}`);
    if (!options.follow) return;
    process.once("SIGINT", interrupted);
    process.once("SIGTERM", interrupted);
    while (!abort.signal.aborted) {
      const current = await stat(path).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
      if (current && (current.ino !== metadata.ino || current.dev !== metadata.dev)) {
        await handle.close();
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        metadata = await handle.stat();
        if (!metadata.isFile()) throw new Error("Console log must be a regular file");
        position = 0;
      }
      const size = (await handle.stat()).size;
      if (size < position) position = 0;
      if (size > position) {
        const buffer = Buffer.alloc(Math.min(size - position, MAX_TAIL_BYTES));
        const read = await handle.read(buffer, 0, buffer.length, position);
        position += read.bytesRead;
        await write(buffer.subarray(0, read.bytesRead));
      }
      await delay(250, undefined, { signal: abort.signal }).catch(error => { if (error.name !== "AbortError") throw error; });
    }
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    await handle?.close();
  }
}
