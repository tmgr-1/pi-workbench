import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isIP } from "node:net";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { PiWorkError, invariant } from "./errors.js";

const PROJECT_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "../..");
const DEFAULT_PATH = resolve(PROJECT_ROOT, "config/default.yaml");

const CONFIG_SHAPE = Object.freeze({
  schemaVersion: null,
  service: { host: null, port: null, tokenFile: null, requestBodyMaxBytes: null, userProcessStartEnabled: null },
  paths: { dataDir: null, stateDir: null, cacheDir: null, workspaceRoot: null },
  pi: { executable: null, requiredVersion: null, packageName: null, autoCompaction: null, runMode: null, stopGraceMs: null, model: null, provider: null, thinking: null, extraExtensions: null },
  scheduler: { executionMode: null, maxActiveAgentRuns: null, maxActiveWorkers: null, allowWorkerSpawnSubagent: null, maxConsecutiveGoalRuns: null, heartbeatIntervalMs: null, leaseTimeoutMs: null, pollIntervalMs: null, maxRecoveryAttemptsPerRun: null },
  supervisor: { autoPlan: null, maxWorkItemsPerDecision: null, maxAutoCyclesPerGoal: null, maxAutoCyclesPerDay: null, requireUserConfirmationForSatisfied: null, requireCoreGoalReadEveryCycle: null },
  direction: { maxFailures: null },
  worker: { defaultRole: null, defaultBudget: { tokenLimit: null, timeLimitSeconds: null, maxTurns: null, maxToolCalls: null }, requireHandoff: null, checkpointAfterToolCalls: null },
  context: { disablePiAutomaticCompaction: null, hardInputBudgetTokens: null, reserveOutputTokens: null, objectizeToolOutputAfterBytes: null, contextOpenMaxBytes: null, contextOpenChunkMaxBytes: null, retryOnContextOverflow: null },
  permissions: { defaultDecision: null, askForUnknownPaths: null, environmentAllowlist: null, hardDeniedPaths: null, hardDeniedCommands: null, approvals: { defaultTtlMinutes: null, allowPermanentGlobalGrant: null, deduplicateEquivalentRequests: null } },
  network: { mode: null, allowedDomains: null, protectedLocalPorts: null, sensitivePaths: null, sensitiveTerms: null },
  web: { maxResponseBytes: null, maxDownloadBytes: null, maxRequestBytes: null, timeoutMs: null },
  git: { maxTransferBytes: null, timeoutMs: null },
  sandbox: { requiredForUnattendedRuns: null, linuxBackend: null, failOpen: null, network: { mode: null, shellAllowedDomains: null }, limits: { commandTimeoutMs: null, maxProcesses: null, maxMemoryMb: null } },
  managedProcess: { enabled: null, maxActive: null, defaultHardTimeoutSeconds: null, maxHardTimeoutSeconds: null, stopGraceSeconds: null, heartbeatIntervalMs: null, maxLogBytesPerStream: null, maxLogReadBytes: null, maxArtifactBytes: null, workspaceAccess: null, limits: { maxProcesses: null, maxMemoryMb: null } },
  browser: { enabled: null, executable: null, profileRoot: null, inheritDefaultUserProfile: null, allowPublicReadNavigation: null, allowedDomains: null, requireApprovalFor: null },
  logging: { level: null, redactSecrets: null, maxFileMb: null, keepFiles: null },
  meta: { projectRoot: null, configPath: null },
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejectUnknownKeys(value, shape, path = "config") {
  invariant(isPlainObject(value), "VALIDATION_FAILED", `${path} must be a mapping`);
  for (const key of Object.keys(value)) {
    invariant(Object.prototype.hasOwnProperty.call(shape, key), "VALIDATION_FAILED", `Unknown configuration key: ${path}.${key}`);
    if (shape[key] !== null) rejectUnknownKeys(value[key], shape[key], `${path}.${key}`);
  }
}

export function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return structuredClone(override);
  const result = structuredClone(base);
  for (const [key, value] of Object.entries(override)) {
    result[key] = key in result ? deepMerge(result[key], value) : structuredClone(value);
  }
  return result;
}

function expandString(value, environment) {
  let expanded = value;
  if (expanded === "~" || expanded.startsWith("~/")) {
    expanded = `${environment.HOME ?? homedir()}${expanded.slice(1)}`;
  }
  expanded = expanded.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, name) => {
    if (!(name in environment)) {
      throw new PiWorkError("VALIDATION_FAILED", `Missing environment variable ${name}`);
    }
    return environment[name];
  });
  return expanded;
}

function expandValues(value, environment) {
  if (typeof value === "string") return expandString(value, environment);
  if (Array.isArray(value)) return value.map((item) => expandValues(item, environment));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandValues(item, environment)]));
  }
  return value;
}

async function parseYaml(path) {
  try {
    return parseSafeYaml(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new PiWorkError("VALIDATION_FAILED", `Cannot parse configuration: ${path}`, {
      cause: error,
      details: { path },
    });
  }
}

function stripComment(line) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote === '"') {
      escaped = true;
      continue;
    }
    if ((character === '"' || character === "'") && (!quote || quote === character)) {
      quote = quote ? null : character;
      continue;
    }
    if (character === "#" && !quote && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitInline(value) {
  const parts = [];
  let quote = null;
  let escaped = false;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote === '"') {
      escaped = true;
      continue;
    }
    if ((character === '"' || character === "'") && (!quote || quote === character)) {
      quote = quote ? null : character;
    } else if (character === "," && !quote) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

function parseScalar(raw) {
  const value = raw.trim();
  if (!value) return "";
  if (/^[&*!]|^<<\s*:/.test(value)) {
    throw new PiWorkError("VALIDATION_FAILED", "YAML aliases, anchors, tags, and merge keys are not supported");
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const body = value.slice(1, -1).trim();
    return body ? splitInline(body).map(parseScalar) : [];
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    const body = value.slice(1, -1).trim();
    const object = {};
    if (!body) return object;
    for (const pair of splitInline(body)) {
      const separator = pair.indexOf(":");
      if (separator < 1) throw new PiWorkError("VALIDATION_FAILED", `Invalid inline mapping: ${value}`);
      object[pair.slice(0, separator).trim()] = parseScalar(pair.slice(separator + 1));
    }
    return object;
  }
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch (error) {
      throw new PiWorkError("VALIDATION_FAILED", `Invalid quoted YAML scalar: ${value}`, { cause: error });
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  if (/^(null|~)$/i.test(value)) return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function splitKeyValue(text, lineNumber) {
  const match = text.match(/^([A-Za-z0-9_.-]+)\s*:(?:\s*(.*))?$/);
  if (!match) throw new PiWorkError("VALIDATION_FAILED", `Invalid YAML mapping on line ${lineNumber}`);
  return [match[1], match[2] ?? ""];
}

export function parseSafeYaml(source) {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/).map((raw, index) => {
    if (/\t/.test(raw.match(/^\s*/)?.[0] ?? "")) {
      throw new PiWorkError("VALIDATION_FAILED", `Tabs are not allowed for YAML indentation (line ${index + 1})`);
    }
    const stripped = stripComment(raw);
    const content = stripped.trimStart();
    return content ? { indent: stripped.length - content.length, content, line: index + 1 } : null;
  }).filter(Boolean);

  if (!lines.length) return {};

  function parseBlock(start, indent) {
    const sequence = lines[start].content.startsWith("- ") || lines[start].content === "-";
    const output = sequence ? [] : {};
    const keys = new Set();
    let index = start;
    while (index < lines.length) {
      const current = lines[index];
      if (current.indent < indent) break;
      if (current.indent > indent) {
        throw new PiWorkError("VALIDATION_FAILED", `Unexpected YAML indentation on line ${current.line}`);
      }
      if (sequence) {
        if (!(current.content === "-" || current.content.startsWith("- "))) break;
        const item = current.content.slice(1).trim();
        if (!item) {
          const next = lines[index + 1];
          if (!next || next.indent <= indent) output.push(null);
          else {
            const parsed = parseBlock(index + 1, next.indent);
            output.push(parsed.value);
            index = parsed.next - 1;
          }
        } else if (/^[A-Za-z0-9_.-]+\s*:/.test(item)) {
          const [key, remainder] = splitKeyValue(item, current.line);
          const object = { [key]: remainder ? parseScalar(remainder) : null };
          const next = lines[index + 1];
          if (next && next.indent > indent) {
            const parsed = parseBlock(index + 1, next.indent);
            if (object[key] === null && !Array.isArray(parsed.value)) Object.assign(object, parsed.value);
            else object[key] = parsed.value;
            index = parsed.next - 1;
          }
          output.push(object);
        } else output.push(parseScalar(item));
      } else {
        if (current.content === "-" || current.content.startsWith("- ")) break;
        const [key, remainder] = splitKeyValue(current.content, current.line);
        if (keys.has(key)) throw new PiWorkError("VALIDATION_FAILED", `Duplicate YAML key '${key}' on line ${current.line}`);
        keys.add(key);
        if (remainder) output[key] = parseScalar(remainder);
        else {
          const next = lines[index + 1];
          if (!next || next.indent <= indent) output[key] = {};
          else {
            const parsed = parseBlock(index + 1, next.indent);
            output[key] = parsed.value;
            index = parsed.next - 1;
          }
        }
      }
      index += 1;
    }
    return { value: output, next: index };
  }

  return parseBlock(0, lines[0].indent).value;
}

export function validateConfig(config) {
  const boolean = (value, name) => invariant(typeof value === "boolean", "VALIDATION_FAILED", `${name} must be boolean`);
  const integer = (value, name, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => invariant(Number.isInteger(value) && value >= minimum && value <= maximum, "VALIDATION_FAILED", `${name} must be an integer between ${minimum} and ${maximum}`);
  const strings = (value, name, maximum = 1024) => {
    invariant(Array.isArray(value), "VALIDATION_FAILED", `${name} must be an array`);
    for (const item of value) invariant(typeof item === "string" && item.length > 0 && item.length <= maximum && !/[\0\r\n]/.test(item), "VALIDATION_FAILED", `${name} contains an invalid value`);
  };
  const domain = (value, name) => invariant(typeof value === "string" && value.length <= 253 && (isIP(value) > 0 || /^[a-z0-9.-]+$/i.test(value) && !value.includes("..") && !value.startsWith(".") && !value.endsWith(".")), "VALIDATION_FAILED", `${name} must contain exact hostnames or IP addresses without wildcards`);
  rejectUnknownKeys(config, CONFIG_SHAPE);
  invariant(config.schemaVersion === 3, "VALIDATION_FAILED", "schemaVersion must be 3");
  invariant(isIP(config.service.host) > 0, "VALIDATION_FAILED", "service.host must be an IPv4 or IPv6 address");
  integer(config.service.port, "service.port", 1, 65535);
  integer(config.service.requestBodyMaxBytes, "service.requestBodyMaxBytes", 1024, 64 * 1024 * 1024);
  boolean(config.service.userProcessStartEnabled, "service.userProcessStartEnabled");
  invariant(config.scheduler.maxActiveAgentRuns === 1, "VALIDATION_FAILED", "scheduler.maxActiveAgentRuns must be 1");
  invariant(config.scheduler.maxActiveWorkers === 1, "VALIDATION_FAILED", "scheduler.maxActiveWorkers must be 1");
  invariant(config.scheduler.allowWorkerSpawnSubagent === false, "VALIDATION_FAILED", "Worker subagents must remain disabled");
  invariant(config.scheduler.executionMode === "serial", "VALIDATION_FAILED", "scheduler.executionMode must be serial");
  for (const key of ["maxConsecutiveGoalRuns", "heartbeatIntervalMs", "leaseTimeoutMs", "pollIntervalMs", "maxRecoveryAttemptsPerRun"]) integer(config.scheduler[key], `scheduler.${key}`, 1);
  invariant(config.supervisor.maxWorkItemsPerDecision === 1, "VALIDATION_FAILED", "Supervisor may create exactly one Work Item per decision");
  for (const key of ["maxAutoCyclesPerGoal", "maxAutoCyclesPerDay"]) integer(config.supervisor[key], `supervisor.${key}`, 1);
  for (const key of ["autoPlan", "requireUserConfirmationForSatisfied", "requireCoreGoalReadEveryCycle"]) boolean(config.supervisor[key], `supervisor.${key}`);
  invariant(config.managedProcess.maxActive === 1, "VALIDATION_FAILED", "managedProcess.maxActive must be 1");
  invariant(config.sandbox.failOpen === false, "VALIDATION_FAILED", "sandbox.failOpen must be false");
  invariant(config.sandbox.requiredForUnattendedRuns === true, "VALIDATION_FAILED", "sandbox.requiredForUnattendedRuns must be true");
  invariant(config.sandbox.linuxBackend === "bubblewrap", "VALIDATION_FAILED", "sandbox.linuxBackend must be bubblewrap");
  invariant(["off", "browser-only", "allowlist"].includes(config.sandbox.network.mode), "VALIDATION_FAILED", "sandbox.network.mode is invalid");
  strings(config.sandbox.network.shellAllowedDomains, "sandbox.network.shellAllowedDomains", 253);
  config.sandbox.network.shellAllowedDomains.forEach((item) => domain(item, "sandbox.network.shellAllowedDomains"));
  invariant(config.permissions.approvals.allowPermanentGlobalGrant === false, "VALIDATION_FAILED", "Permanent global grants are forbidden");
  invariant(config.permissions.defaultDecision === "deny", "VALIDATION_FAILED", "permissions.defaultDecision must be deny");
  boolean(config.permissions.askForUnknownPaths, "permissions.askForUnknownPaths");
  boolean(config.permissions.approvals.deduplicateEquivalentRequests, "permissions.approvals.deduplicateEquivalentRequests");
  config.permissions.approvals.deduplicateEquivalentRequests = true;
  integer(config.permissions.approvals.defaultTtlMinutes, "permissions.approvals.defaultTtlMinutes", 0, 525600);
  // Human decisions never expire. Accept legacy TTL values on upgrade, but do
  // not let an old installed configuration reinstate a decision deadline.
  config.permissions.approvals.defaultTtlMinutes = 0;
  strings(config.permissions.environmentAllowlist, "permissions.environmentAllowlist", 100);
  for (const name of config.permissions.environmentAllowlist) invariant(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name), "VALIDATION_FAILED", `Invalid environment allowlist name: ${name}`);
  strings(config.permissions.hardDeniedPaths, "permissions.hardDeniedPaths", 4096);
  for (const path of config.permissions.hardDeniedPaths) invariant(isAbsolute(path), "VALIDATION_FAILED", "Every hard-denied path must be absolute");
  strings(config.permissions.hardDeniedCommands, "permissions.hardDeniedCommands", 100);
  invariant(["public", "allowlist", "off"].includes(config.network.mode), "VALIDATION_FAILED", "network.mode must be public, allowlist, or off");
  strings(config.network.allowedDomains, "network.allowedDomains", 253);
  config.network.allowedDomains.forEach(item => domain(item, "network.allowedDomains"));
  invariant(Array.isArray(config.network.protectedLocalPorts), "VALIDATION_FAILED", "network.protectedLocalPorts must be an array");
  config.network.protectedLocalPorts.forEach(port => integer(port, "network.protectedLocalPorts", 1, 65535));
  strings(config.network.sensitivePaths, "network.sensitivePaths", 1000);
  strings(config.network.sensitiveTerms, "network.sensitiveTerms", 1000);
  for (const key of ["maxResponseBytes", "maxDownloadBytes", "maxRequestBytes", "timeoutMs"]) integer(config.web[key], `web.${key}`, 1, 1024 * 1024 * 1024);
  integer(config.git.maxTransferBytes, "git.maxTransferBytes", 1, 1024 * 1024 * 1024);
  integer(config.git.timeoutMs, "git.timeoutMs", 1000, 3600000);
  for (const key of ["dataDir", "stateDir", "cacheDir", "workspaceRoot"]) {
    invariant(typeof config.paths[key] === "string" && isAbsolute(config.paths[key]), "VALIDATION_FAILED", `paths.${key} must be absolute`);
    invariant(resolve(config.paths[key]) !== "/" && resolve(config.paths[key]) !== resolve(homedir()), "VALIDATION_FAILED", `paths.${key} cannot be the filesystem root or home directory`);
  }
  const ownedPaths = [config.paths.dataDir, config.paths.stateDir, config.paths.cacheDir].map((path) => resolve(path));
  const contains = (root, candidate) => { const value = relative(root, candidate); return value === "" || value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
  for (let left = 0; left < ownedPaths.length; left += 1) for (let right = left + 1; right < ownedPaths.length; right += 1) {
    invariant(!contains(ownedPaths[left], ownedPaths[right]) && !contains(ownedPaths[right], ownedPaths[left]), "VALIDATION_FAILED", "dataDir, stateDir, and cacheDir must be distinct non-overlapping directories");
  }
  for (const owned of ownedPaths) invariant(!contains(owned, resolve(config.paths.workspaceRoot)) && !contains(resolve(config.paths.workspaceRoot), owned), "VALIDATION_FAILED", "workspaceRoot cannot overlap dataDir, stateDir, or cacheDir");
  invariant(typeof config.service.tokenFile === "string" && isAbsolute(config.service.tokenFile), "VALIDATION_FAILED", "service.tokenFile must be absolute");
  invariant(typeof config.pi.executable === "string" && config.pi.executable.length > 0 && !/[\0\r\n]/.test(config.pi.executable), "VALIDATION_FAILED", "pi.executable is invalid");
  invariant(typeof config.pi.requiredVersion === "string" && /^\d+\.\d+\.\d+$/.test(config.pi.requiredVersion), "VALIDATION_FAILED", "pi.requiredVersion must be exact");
  invariant(config.pi.runMode === "rpc", "VALIDATION_FAILED", "Pi must use RPC");
  boolean(config.pi.autoCompaction, "pi.autoCompaction");
  integer(config.pi.stopGraceMs, "pi.stopGraceMs", 100, 120000);
  invariant(config.pi.model === null || typeof config.pi.model === "string" && config.pi.model.length > 0, "VALIDATION_FAILED", "pi.model must be null or a non-empty string");
  invariant(config.pi.provider === null || typeof config.pi.provider === "string" && config.pi.provider.length > 0, "VALIDATION_FAILED", "pi.provider must be null or a non-empty string");
  invariant(typeof config.pi.thinking === "string" && config.pi.thinking.length > 0, "VALIDATION_FAILED", "pi.thinking is invalid");
  invariant(Array.isArray(config.pi.extraExtensions) && config.pi.extraExtensions.length <= 8, "VALIDATION_FAILED", "pi.extraExtensions must be an array of at most 8 trusted extension paths");
  for (const path of config.pi.extraExtensions) invariant(typeof path === "string" && isAbsolute(path), "VALIDATION_FAILED", "Every pi.extraExtensions entry must be an absolute path");
  integer(config.direction.maxFailures, "direction.maxFailures", 1, 100);
  invariant(["RESEARCHER", "IMPLEMENTER", "VERIFIER", "INTEGRATOR", "MAINTAINER"].includes(config.worker.defaultRole), "VALIDATION_FAILED", "worker.defaultRole is invalid");
  if (config.worker.defaultBudget.tokenLimit !== null) integer(config.worker.defaultBudget.tokenLimit, "worker.defaultBudget.tokenLimit", 1);
  for (const key of ["timeLimitSeconds", "maxTurns", "maxToolCalls"]) integer(config.worker.defaultBudget[key], `worker.defaultBudget.${key}`, 1);
  boolean(config.worker.requireHandoff, "worker.requireHandoff");
  integer(config.worker.checkpointAfterToolCalls, "worker.checkpointAfterToolCalls", 1);
  boolean(config.context.disablePiAutomaticCompaction, "context.disablePiAutomaticCompaction");
  for (const key of ["hardInputBudgetTokens", "reserveOutputTokens", "objectizeToolOutputAfterBytes", "contextOpenMaxBytes", "contextOpenChunkMaxBytes"]) integer(config.context[key], `context.${key}`, 1);
  invariant(config.context.reserveOutputTokens < config.context.hardInputBudgetTokens, "VALIDATION_FAILED", "context reserve must be smaller than the hard input budget");
  invariant(config.context.contextOpenChunkMaxBytes <= config.context.contextOpenMaxBytes, "VALIDATION_FAILED", "Context chunk limit cannot exceed the open limit");
  integer(config.context.retryOnContextOverflow, "context.retryOnContextOverflow", 0, 1);
  boolean(config.managedProcess.enabled, "managedProcess.enabled");
  invariant(config.managedProcess.workspaceAccess === "read-only", "VALIDATION_FAILED", "Managed Process workspaceAccess must be read-only");
  for (const key of ["defaultHardTimeoutSeconds", "maxHardTimeoutSeconds", "stopGraceSeconds", "heartbeatIntervalMs", "maxLogBytesPerStream", "maxLogReadBytes", "maxArtifactBytes"]) integer(config.managedProcess[key], `managedProcess.${key}`, 1);
  invariant(config.managedProcess.defaultHardTimeoutSeconds <= config.managedProcess.maxHardTimeoutSeconds, "VALIDATION_FAILED", "Managed Process default timeout exceeds its maximum");
  invariant(config.managedProcess.maxLogReadBytes <= config.managedProcess.maxLogBytesPerStream, "VALIDATION_FAILED", "Managed Process log read limit exceeds its stream limit");
  for (const key of ["maxProcesses", "maxMemoryMb"]) integer(config.managedProcess.limits[key], `managedProcess.limits.${key}`, 1);
  for (const key of ["commandTimeoutMs", "maxProcesses", "maxMemoryMb"]) integer(config.sandbox.limits[key], `sandbox.limits.${key}`, 1);
  for (const key of ["enabled", "inheritDefaultUserProfile", "allowPublicReadNavigation"]) boolean(config.browser[key], `browser.${key}`);
  invariant(config.browser.inheritDefaultUserProfile === false, "VALIDATION_FAILED", "The ordinary browser profile cannot be inherited");
  invariant(typeof config.browser.executable === "string" && config.browser.executable.length > 0, "VALIDATION_FAILED", "browser.executable is invalid");
  invariant(typeof config.browser.profileRoot === "string" && isAbsolute(config.browser.profileRoot) && contains(resolve(config.paths.dataDir), resolve(config.browser.profileRoot)), "VALIDATION_FAILED", "browser.profileRoot must be beneath dataDir");
  strings(config.browser.allowedDomains, "browser.allowedDomains", 253);
  config.browser.allowedDomains.forEach((item) => domain(item, "browser.allowedDomains"));
  strings(config.browser.requireApprovalFor, "browser.requireApprovalFor", 100);
  for (const action of ["enter-sensitive-data", "send", "publish", "delete", "purchase", "grant-access", "login-change"]) invariant(config.browser.requireApprovalFor.includes(action), "VALIDATION_FAILED", `browser.requireApprovalFor must include ${action}`);
  invariant(["debug", "info", "warn", "error"].includes(config.logging.level), "VALIDATION_FAILED", "logging.level is invalid");
  boolean(config.logging.redactSecrets, "logging.redactSecrets");
  integer(config.logging.maxFileMb, "logging.maxFileMb", 1);
  integer(config.logging.keepFiles, "logging.keepFiles", 1);
  return config;
}

export async function loadConfig(options = {}) {
  const environment = { ...process.env, ...(options.environment ?? {}) };
  const defaults = await parseYaml(options.defaultPath ?? DEFAULT_PATH);
  const explicitPath = options.path ?? environment.PI_WORK_CONFIG;
  const user = explicitPath ? await parseYaml(resolve(explicitPath)) : null;
  let config = deepMerge(defaults, user ?? {});
  config = expandValues(config, environment);
  if (environment.PI_WORK_DATA_DIR) config.paths.dataDir = resolve(environment.PI_WORK_DATA_DIR);
  if (environment.PI_WORK_STATE_DIR) config.paths.stateDir = resolve(environment.PI_WORK_STATE_DIR);
  if (environment.PI_WORK_CACHE_DIR) config.paths.cacheDir = resolve(environment.PI_WORK_CACHE_DIR);
  if (environment.PI_WORK_WORKSPACE_ROOT) config.paths.workspaceRoot = resolve(environment.PI_WORK_WORKSPACE_ROOT);
  if (environment.PI_WORK_TOKEN_FILE) config.service.tokenFile = resolve(environment.PI_WORK_TOKEN_FILE);
  if (environment.PI_WORK_PORT) config.service.port = Number(environment.PI_WORK_PORT);
  if (environment.PI_WORK_HOST) config.service.host = environment.PI_WORK_HOST;
  if (environment.PI_WORK_PI_EXECUTABLE) config.pi.executable = environment.PI_WORK_PI_EXECUTABLE;
  // PI_WORK_DATA_DIR is a deployment override, so its owned browser profile must
  // move with it even when the installed config is a verbatim copy of defaults.
  if (environment.PI_WORK_DATA_DIR || !Object.prototype.hasOwnProperty.call(user?.browser ?? {}, "profileRoot") && Object.prototype.hasOwnProperty.call(user?.paths ?? {}, "dataDir")) {
    config.browser.profileRoot = resolve(config.paths.dataDir, "browser-profiles");
  }
  config.meta = {
    projectRoot: PROJECT_ROOT,
    configPath: explicitPath ? resolve(explicitPath) : null,
  };
  return validateConfig(config);
}

export function redactConfig(config) {
  const redacted = structuredClone(config);
  if (redacted.service) redacted.service.tokenFile = "<redacted-path>";
  if (redacted.network?.sensitiveTerms?.length) redacted.network.sensitiveTerms = ["<redacted-sensitive-terms>"];
  return redacted;
}

export { DEFAULT_PATH, PROJECT_ROOT };
