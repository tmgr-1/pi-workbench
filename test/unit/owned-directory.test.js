import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimOwnedDirectory, verifyOwnedDirectory } from "../../src/core/owned-directory.js";

test("owned directories can only be claimed while empty and retain a typed marker", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-work-owned-test-"));
  t.after(async () => (await import("node:fs/promises")).rm(root, { recursive: true, force: true }));
  const data = join(root, "data");
  assert.equal((await claimOwnedDirectory(data, "data")).created, true);
  assert.equal((await verifyOwnedDirectory(data, "data")).marker.product, "pi-workbench");
  assert.equal((await claimOwnedDirectory(data, "data")).created, false);
  await assert.rejects(verifyOwnedDirectory(data, "cache"), { code: "VALIDATION_FAILED" });

  const occupied = join(root, "occupied");
  await mkdir(occupied);
  await writeFile(join(occupied, "user-file.txt"), "do not claim");
  await assert.rejects(claimOwnedDirectory(occupied, "cache"), { code: "VALIDATION_FAILED" });

  const link = join(root, "link");
  await symlink(data, link);
  await assert.rejects(verifyOwnedDirectory(link, "data"), { code: "VALIDATION_FAILED" });
});

