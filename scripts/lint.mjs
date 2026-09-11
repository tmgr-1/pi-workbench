import { readFile, readdir } from "node:fs/promises";
import { extname, join, resolve, dirname } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const ignored = new Set([".git", "node_modules", "dist"]);
const sources = [];

async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if ([".js", ".mjs", ".ts", ".json", ".yaml", ".yml", ".md", ".css", ".html", ".sh"].includes(extname(path)) || entry.name === "MANIFEST.sha256") sources.push(path);
  }
}

await walk(root);
const failures = [];
for (const path of sources) {
  const content = await readFile(path, "utf8");
  if (content.includes("\r\n")) failures.push(`${path}: CRLF line endings`);
  if (extname(path) !== ".md") {
    content.split("\n").forEach((line, index) => {
      if (/[ \t]+$/.test(line)) failures.push(`${path}:${index + 1}: trailing whitespace`);
    });
  }
  if (extname(path) === ".json") {
    try { JSON.parse(content); } catch (error) { failures.push(`${path}: invalid JSON: ${error.message}`); }
  }
}
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Linted ${sources.length} source and documentation files\n`);
}
