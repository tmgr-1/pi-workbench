import { chmod } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { atomicWrite, DirectoryLock, fileExists } from "./fs.js";
import { invariant } from "./errors.js";

export function validateApiToken(token) {
  invariant(typeof token === "string" && token.length >= 16 && token.length <= 4096 && /^[A-Za-z0-9._~+/-]+=*$/.test(token),
    "VALIDATION_FAILED", "API token must be 16–4096 characters using letters, digits, or . _ ~ + / - with optional trailing =; use a long random token");
  return token;
}

export async function writeApiToken(config, token) {
  validateApiToken(token);
  await DirectoryLock.with(`${config.service.tokenFile}.lock`, () => atomicWrite(config.service.tokenFile, `${token}\n`, { mode: 0o600 }));
}

export async function ensureApiToken(config) {
  await DirectoryLock.with(`${config.service.tokenFile}.lock`, async () => {
    if (!await fileExists(config.service.tokenFile)) await atomicWrite(config.service.tokenFile, `${randomBytes(32).toString("base64url")}\n`, { mode: 0o600 });
    await chmod(config.service.tokenFile, 0o600);
  });
}
