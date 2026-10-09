import { join } from "node:path";
import { DirectoryLock, atomicJson, readJson, sha256 } from "../core/fs.js";
import { PiWorkError } from "../core/errors.js";

export class IdempotencyStore {
  constructor(stateDir) {
    this.root = join(stateDir, "idempotency");
  }

  async execute(key, fingerprintInput, callback) {
    if (!key) return callback();
    if (!/^[A-Za-z0-9._:-]{8,200}$/.test(key)) {
      throw new PiWorkError("VALIDATION_FAILED", "Idempotency-Key must be 8-200 safe characters");
    }
    const fingerprint = sha256(JSON.stringify(fingerprintInput));
    const path = join(this.root, `${sha256(key)}.json`);
    return DirectoryLock.with(`${path}.lock`, async () => {
      const existing = await readJson(path, null);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new PiWorkError("IDEMPOTENCY_CONFLICT", "Idempotency key was already used with different input");
        }
        return structuredClone(existing.result);
      }
      const result = await callback();
      const goalIds = new Set();
      const collect = value => {
        if (!value || typeof value !== "object") return;
        for (const [name, item] of Object.entries(value)) {
          if (["goalId", "id"].includes(name) && typeof item === "string" && /^goal_[0-9A-Z]{10,64}$/.test(item)) goalIds.add(item);
          if (typeof item === "object") collect(item);
        }
      };
      collect(fingerprintInput.body);
      collect(result);
      const urlGoal = fingerprintInput.url?.match(/\/goals\/(goal_[0-9A-Z]{10,64})(?:\/|$)/)?.[1];
      if (urlGoal) goalIds.add(urlGoal);
      await atomicJson(path, {
        keyHash: sha256(key),
        fingerprint,
        result,
        goalIds: [...goalIds],
        createdAt: new Date().toISOString(),
      });
      return result;
    });
  }
}
