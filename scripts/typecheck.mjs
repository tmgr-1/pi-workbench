import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir } from "node:fs/promises";
import { extname, join, resolve, dirname } from "node:path";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const files = [];

async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if ([".js", ".mjs", ".ts"].includes(extname(path))) files.push(path);
  }
}

await walk(root);
for (const path of files) {
  const args = extname(path) === ".ts" ? ["--experimental-strip-types", "--check", path] : ["--check", path];
  await execFileAsync(process.execPath, args);
}
process.stdout.write(`Syntax/type surface checked for ${files.length} files\n`);

