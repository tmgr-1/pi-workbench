#!/usr/bin/env node
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, parse, resolve } from "node:path";

function usage() {
  process.stderr.write("Usage: node scripts/pi-profile.mjs capture|remove-extras PROFILE_DIR MANIFEST\n");
  process.exitCode = 2;
}

async function entriesBelow(root) {
  const result = [];
  async function visit(directory, relative = "") {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const path = `${root}/${name}`;
      const metadata = await lstat(path);
      const type = metadata.isDirectory() ? "directory" : metadata.isSymbolicLink() ? "symlink" : metadata.isFile() ? "file" : "other";
      result.push({ path: name, type });
      if (type === "directory") await visit(path, name);
    }
  }
  await visit(root);
  return result;
}

const [action, rawRoot, rawManifest] = process.argv.slice(2);
if (!action || !rawRoot || !rawManifest || !["capture", "remove-extras"].includes(action)) {
  usage();
} else {
  const root = resolve(rawRoot);
  const manifestPath = resolve(rawManifest);
  if (root === parse(root).root) throw new Error("Refusing to snapshot or restore a filesystem root");
  if (action === "capture") {
    const manifest = { schemaVersion: 1, root, entries: await entriesBelow(root) };
    await mkdir(dirname(manifestPath), { recursive: true, mode: 0o700 });
    const temporary = `${manifestPath}.tmp-${process.pid}`;
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, manifestPath);
  } else {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest.schemaVersion !== 1 || resolve(manifest.root) !== root || !Array.isArray(manifest.entries)) throw new Error("Pi profile baseline does not match the requested profile");
    const initial = new Set(manifest.entries.map((entry) => entry.path));
    const current = await entriesBelow(root);
    const extras = current.filter((entry) => !initial.has(entry.path)).sort((left, right) => right.path.split("/").length - left.path.split("/").length || right.path.localeCompare(left.path));
    for (const entry of extras) await rm(`${root}/${entry.path}`, { recursive: entry.type === "directory", force: true });
    process.stdout.write(`Removed ${extras.length} path(s) created beneath the Pi profile after installation.\n`);
  }
}
