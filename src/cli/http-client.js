import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PiWorkError } from "../core/errors.js";
import { readJson } from "../core/fs.js";
import { localServiceUrl } from "../core/service-address.js";
import { readRuntimeToken } from "../core/runtime-credentials.js";

export class LocalApiClient {
  constructor(config) {
    this.config = config;
  }

  async endpoint() {
    const runtime = await readJson(join(this.config.paths.stateDir, "service.json"), null);
    return runtime?.url ?? localServiceUrl(this.config.service.host, this.config.service.port);
  }

  async token() {
    const runtime = await readJson(join(this.config.paths.stateDir, "service.json"), null);
    if (runtime?.tokenSource === "temporary") return readRuntimeToken(this.config, runtime);
    try {
      return (await readFile(this.config.service.tokenFile, "utf8")).trim();
    } catch (error) {
      throw new PiWorkError("AUTH_REQUIRED", "Pi Workbench has not been initialized; run 'pi-work init' first", { cause: error });
    }
  }

  async request(method, path, options = {}) {
    const headers = { accept: "application/json", connection: "close", ...(options.headers ?? {}) };
    if (path !== "/api/v1/health") headers.authorization = `Bearer ${await this.token()}`;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.mutate) headers["idempotency-key"] = options.idempotencyKey ?? randomUUID();
    const response = await fetch(`${await this.endpoint()}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    }).catch((error) => {
      throw new PiWorkError("INTERNAL_ERROR", "Pi Workbench service is not reachable", { cause: error });
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new PiWorkError(payload?.error?.code ?? "INTERNAL_ERROR", payload?.error?.message ?? `HTTP ${response.status}`, {
        status: response.status,
        retryable: payload?.error?.retryable,
        details: payload?.error?.details,
      });
    }
    return { data: payload, headers: response.headers, status: response.status };
  }

  get(path) { return this.request("GET", path).then((result) => result.data); }
  post(path, body, options = {}) { return this.request("POST", path, { ...options, body, mutate: options.mutate ?? true }).then((result) => result.data); }
}
