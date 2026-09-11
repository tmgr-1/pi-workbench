import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const output = join(root, "dist");
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

await rm(output, { recursive: true, force: true });
await mkdir(join(output, "web"), { recursive: true });
await mkdir(join(output, "openapi"), { recursive: true });
await cp(join(root, "src", "web"), join(output, "web"), { recursive: true });
await cp(join(root, "design", "openapi", "openapi.yaml"), join(output, "openapi", "openapi.yaml"));
await writeFile(join(output, "build-info.json"), `${JSON.stringify({ name: packageJson.name, version: packageJson.version, schemaVersion: 1 }, null, 2)}\n`);
process.stdout.write(`Built ${packageJson.name}@${packageJson.version} in dist/\n`);

