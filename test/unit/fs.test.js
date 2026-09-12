import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendJsonLine, atomicJson, DirectoryLock, readJson, repairJsonLines } from "../../src/core/fs.js";
import { fixture } from "../helpers.js";

test("atomic JSON and JSONL tail repair preserve complete records", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const json = join(fx.root, "state.json");
  await atomicJson(json, { revision: 1 });
  assert.deepEqual(await readJson(json), { revision: 1 });
  const log = join(fx.root, "events.jsonl");
  await appendJsonLine(log, { id: 1 });
  await appendJsonLine(log, { id: 2 });
  await appendFile(log, '{"id":');
  assert.deepEqual(await repairJsonLines(log), { repaired: true, lines: 2 });
  assert.equal(await readFile(log, "utf8"), '{"id":1}\n{"id":2}\n');
});

test("directory lock excludes a second live owner", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const path = join(fx.root, "lock");
  const first = await new DirectoryLock(path).acquire();
  await assert.rejects(new DirectoryLock(path).acquire({ timeoutMs: 30, staleMs: 0 }), { code: "REVISION_CONFLICT" });
  await first.release();
  const second = await new DirectoryLock(path).acquire({ timeoutMs: 30 });
  await second.release();
});

test("concurrent lock acquisition never removes a freshly-created owner directory", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const path = join(fx.root, "contended-lock");
  let active = 0; let maximum = 0;
  await Promise.all(Array.from({ length: 20 }, async () => DirectoryLock.with(path, async () => {
    active += 1; maximum = Math.max(maximum, active);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2));
    active -= 1;
  })));
  assert.equal(maximum, 1);
});
