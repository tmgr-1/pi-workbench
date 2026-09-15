#!/usr/bin/env node
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, parse, relative, resolve, sep } from "node:path";

function usage() {
  process.stderr.write("Usage: node scripts/pi-profile.mjs capture|validate|remove-extras PROFILE_DIR MANIFEST\n");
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
if (!action || !rawRoot || !rawManifest || !["capture", "validate", "remove-extras"].includes(action)) {
  usage();
} else {
  const requestedRoot = resolve(rawRoot);
  const manifestPath = resolve(rawManifest);
  const systemRoot = parse(requestedRoot).root;
  const home = resolve(homedir());
  const relationToHome = relative(requestedRoot, home);
  if (requestedRoot === systemRoot || requestedRoot === home || relationToHome === "" || relationToHome !== ".." && !relationToHome.startsWith(`..${sep}`)) {
    throw new Error("Refusing to snapshot or restore a broad filesystem or home directory");
  }
  if (action === "capture") {
    const rootExisted = await lstat(requestedRoot).then((metadata) => {
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("Pi profile root must be a real directory");
      return true;
    }).catch((error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    const root = rootExisted ? await realpath(requestedRoot) : requestedRoot;
    const manifest = { schemaVersion: 1, root, rootExisted, entries: await entriesBelow(root) };
    await mkdir(dirname(manifestPath), { recursive: true, mode: 0o700 });
    const temporary = `${manifestPath}.tmp-${process.pid}`;
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, manifestPath);
  } else {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const root = await realpath(requestedRoot).catch((error) => error.code === "ENOENT" ? requestedRoot : Promise.reject(error));
    if (manifest.schemaVersion !== 1 || resolve(manifest.root) !== root || typeof manifest.rootExisted !== "boolean" || !Array.isArray(manifest.entries) || !manifest.rootExisted && manifest.entries.length) throw new Error("Pi profile baseline does not match the requested profile");
    for (const entry of manifest.entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path || entry.path.startsWith("/") || entry.path.split("/").includes("..")) throw new Error("Pi profile baseline contains an unsafe path");
    }
    if (action === "remove-extras") {
      const initial = new Set(manifest.entries.map((entry) => entry.path));
      const current = await entriesBelow(root);
      const extras = current.filter((entry) => !initial.has(entry.path)).sort((left, right) => right.path.split("/").length - left.path.split("/").length || right.path.localeCompare(left.path));
      for (const entry of extras) await rm(`${root}/${entry.path}`, { recursive: entry.type === "directory", force: true });
      if (manifest.rootExisted === false) await rm(root, { recursive: true, force: true });
      process.stdout.write(`Removed ${extras.length} path(s) created beneath the Pi profile after installation.\n`);
    }
  }
}
