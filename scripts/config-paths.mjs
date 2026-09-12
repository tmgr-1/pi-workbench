#!/usr/bin/env node
import { loadConfig } from "../src/core/config.js";

const [configPath] = process.argv.slice(2);
const config = await loadConfig({ path: configPath });
const values = [config.paths.dataDir, config.paths.stateDir, config.paths.cacheDir, config.paths.workspaceRoot, config.service.tokenFile];
if (values.some((value) => /[\0\r\n]/.test(value))) throw new Error("Configured paths cannot contain control characters");
process.stdout.write(`${values.join("\n")}\n`);

