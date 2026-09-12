#!/usr/bin/env node
import { claimOwnedDirectory, verifyOwnedDirectory } from "../src/core/owned-directory.js";

const [action, kind, path] = process.argv.slice(2);
if (!path || !["data", "state", "cache"].includes(kind) || !["claim", "verify"].includes(action)) {
  process.stderr.write("Usage: node scripts/owned-path.mjs claim|verify data|state|cache PATH\n");
  process.exitCode = 2;
} else {
  const result = action === "claim" ? await claimOwnedDirectory(path, kind) : await verifyOwnedDirectory(path, kind);
  process.stdout.write(`${result.root}\n`);
}

