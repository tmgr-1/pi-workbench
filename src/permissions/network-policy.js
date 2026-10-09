import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { sha256 } from "../core/fs.js";
import { loadConfig } from "../core/config.js";
import { scanPiWorkProcesses } from "../../scripts/process-scan.mjs";
import { approvalFingerprint, authorizeGrant, scopeHash } from "./approval-grants.js";

export const NETWORK_DEFAULTS = Object.freeze({ mode: "public", allowedDomains: [], protectedLocalPorts: [43117], sensitivePaths: [".env", ".env.*", "**/.env", "**/.env.*", "**/*.key", "**/*.pem", "**/secrets/**"], sensitiveTerms: [] });

export function normalizeHostname(host) {
  return String(host).toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

export function normalizedAddress(address) {
  let value = normalizeHostname(address).split("%")[0];
  if (isIP(value) === 6) value = normalizeHostname(new URL(`http://[${value}]/`).hostname);
  const mapped = value.match(/^::ffff:([a-f\d]+):([a-f\d]+)$/i);
  if (mapped) {
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return value;
}

export function privateAddress(address) {
  const value = normalizedAddress(address);
  if (isIP(value) === 4) {
    const [a, b, c] = value.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || a === 100 && b >= 64 && b <= 127
      || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31
      || a === 192 && (b === 168 || b === 0 || b === 2)
      || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)
      || a === 203 && b === 0 && c === 113;
  }
  // Only native global-unicast IPv6 is public. Translation/tunnelling and
  // documentation ranges must not provide an IPv4/private-address bypass.
  if (isIP(value) !== 6 || !/^[23]/.test(value)) return true;
  return /^2001:(?:0:|db8:|[12][0-9a-f]:)/.test(value) || value.startsWith("2002:");
}

export { scopeHash };
export function urlScope(url) { const target = new URL(url); return { origin: target.origin, urlSha256: sha256(target.href) }; }

export function sensitiveData({ url = "", headers = {}, body = "", sourcePaths = [], sensitive = false }, settings = NETWORK_DEFAULTS) {
  const reasons = new Set(sensitive ? ["declared-sensitive"] : []);
  const text = `${url}\n${JSON.stringify(headers)}\n${body}`;
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch {}
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|AKIA[A-Z0-9]{16})|\beyJ[\w-]+\.[\w-]+\.[\w-]+/.test(decoded)) reasons.add("credential-pattern");
  if (/(?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|cookie)["'\s]*[:=]["'\s]*[^\s&,"'}]{4,}/i.test(decoded)) reasons.add("sensitive-field");
  if (Object.keys(headers).some(key => /^(authorization|cookie|x-api-key|proxy-authorization)$/i.test(key))) reasons.add("credential-header");
  for (const term of settings.sensitiveTerms ?? []) if (term && decoded.includes(term)) reasons.add("configured-sensitive-term");
  for (const path of sourcePaths) {
    for (const pattern of settings.sensitivePaths ?? NETWORK_DEFAULTS.sensitivePaths) {
      const expression = pattern.split("**").map(part => part.split("*").map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*");
      if (new RegExp(`(?:^|/)${expression}$`, "i").test(path)) reasons.add("sensitive-source-path");
    }
  }
  return [...reasons].sort();
}

export function changesExternalState(method, url, body = "", effect = "read") {
  if (effect === "external-change" || ["PUT", "PATCH", "DELETE"].includes(method)) return true;
  const actions = /(?:^|[/.\s:_-])(?:delete|remove|publish|purchase|payments?|pay|transfer|send|grant|authorize|revoke|create|update|destroy|checkout)(?:$|[/.\s:_-])/i;
  const parsed = new URL(url);
  // A search *about* deleting/paying is not itself an external change. Inspect
  // action fields, not arbitrary query text or every word of a JSON body.
  for (const key of ["action", "operation", "method"]) if (actions.test(parsed.searchParams.get(key) ?? "")) return true;
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return false;
  if (actions.test(parsed.pathname)) return true;
  let payload;
  try { payload = JSON.parse(body); } catch {}
  if (payload && typeof payload === "object") {
    if (["action", "operation", "operationType", "method"].some(key => typeof payload[key] === "string" && (actions.test(payload[key]) || payload[key] === "mutation"))) return true;
    return typeof payload.query === "string" && /^\s*mutation\b/.test(payload.query);
  }
  return /^\s*mutation\b/.test(body);
}

export class NetworkPolicy {
  constructor(config, store, options = {}) {
    this.config = config;
    this.store = store;
    this.settings = { ...NETWORK_DEFAULTS, ...config.network };
    this.lookup = options.lookup ?? lookup;
    this.controlPorts = new Set([43117, config.service?.port, ...this.settings.protectedLocalPorts].filter(Boolean));
    this.scannedAt = 0;
  }

  async refreshControlPorts() {
    if (!this.config.meta?.projectRoot || Date.now() - this.scannedAt < 5000) return;
    this.scannedAt = Date.now();
    const processes = await scanPiWorkProcesses(this.config.meta.projectRoot);
    for (const entry of processes.filter(item => item.type === "cli" && item.command === "serve")) {
      try {
        const config = await loadConfig({ path: entry.configPath ? resolve(entry.cwd, entry.configPath) : undefined, environment: entry.configurationEnvironment });
        const runtime = JSON.parse(await readFile(join(config.paths.stateDir, "service.json"), "utf8"));
        if (runtime.pid === entry.pid && String(runtime.processStartTime) === entry.startTimeTicks) this.controlPorts.add(Number(new URL(runtime.url).port));
      } catch { /* The current endpoint and explicitly configured ports remain protected. */ }
    }
  }

  async hasGrant(context, type, scope) {
    const grants = [...(context.permission?.grants ?? [])].sort((left, right) => Number(left.grantMode === "once") - Number(right.grantMode === "once"));
    for (const grant of grants) {
      if (grant.type === type && approvalFingerprint(type, grant.requestedScope) === approvalFingerprint(type, scope) && await authorizeGrant(this.store, grant, context)) return true;
    }
    return false;
  }

  async requireGrant(context, type, scope, reason, risk = "high") {
    if (await this.hasGrant(context, type, scope)) return;
    const approval = await this.store.requestApproval({ goalId: context.goalId, workItemId: context.workItemId, runId: context.runId, type, requestedScope: scope, reason, risk, proposedAction: reason });
    throw new PiWorkError("APPROVAL_REQUIRED", reason, { details: { approvalId: approval.id, type, requestedScope: scope } });
  }

  async target(raw, context) {
    let url;
    try { url = new URL(raw); } catch { throw new PiWorkError("VALIDATION_FAILED", "Invalid network URL"); }
    invariant(["http:", "https:"].includes(url.protocol), "PERMISSION_DENIED", "Only HTTP(S) transports are supported");
    invariant(!url.username && !url.password, "PERMISSION_DENIED", "Credentials in URLs are forbidden; use an explicitly approved request header");
    invariant(this.settings.mode !== "off", "PERMISSION_DENIED", "Network tools are disabled by network.mode");
    url.hash = "";
    const hostname = normalizeHostname(url.hostname);
    const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await this.lookup(hostname, { all: true, verbatim: true });
    invariant(addresses.length && addresses.every(entry => isIP(entry.address)), "PERMISSION_DENIED", "DNS did not return valid addresses");
    await this.refreshControlPorts();
    const local = new Set(["127.0.0.1", "::1", "0.0.0.0", "::", ...Object.values(networkInterfaces()).flat().filter(Boolean).map(item => normalizedAddress(item.address))]);
    const localTarget = addresses.some(entry => local.has(normalizedAddress(entry.address)) || normalizedAddress(entry.address).startsWith("127."));
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    invariant(!(localTarget && this.controlPorts.has(port)), "PERMISSION_DENIED", "Agent network tools cannot access a Pi Workbench management endpoint");
    const privateTarget = addresses.some(entry => privateAddress(entry.address));
    const scope = { origin: url.origin, addresses: [...new Set(addresses.map(entry => normalizedAddress(entry.address)))].sort() };
    if (privateTarget || this.settings.mode === "allowlist" && !this.settings.allowedDomains.some(domain => normalizeHostname(domain) === hostname)) {
      await this.requireGrant(context, "network.access", scope, `${privateTarget ? "Access private/local network resource" : "Access public host outside configured allowlist"}: ${url.origin}`);
    }
    return { url, endpoint: addresses[0], privateTarget };
  }

  async request(input, context) {
    const target = await this.target(input.url, context);
    const reasons = sensitiveData(input, this.settings);
    if (changesExternalState(input.method ?? "GET", input.url, input.body, input.effect)) reasons.push("external-system-change");
    if (reasons.length) {
      const scope = { ...urlScope(target.url.href), method: input.method ?? "GET", requestSha256: scopeHash({ url: target.url.href, method: input.method ?? "GET", headers: input.headers ?? {}, body: input.body ?? "", effect: input.effect ?? "read" }), reasons: [...new Set(reasons)].sort() };
      await this.requireGrant(context, "web.send", scope, `Approve ${scope.method} to ${target.url.origin}: ${scope.reasons.join(", ")}. The approval is bound to this exact request; sensitive values are not displayed.`);
    }
    return target;
  }
}
