import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { PiWorkError, invariant } from "./errors.js";

const PROJECT_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "../..");
const DEFAULT_PATH = resolve(PROJECT_ROOT, "config/default.yaml");

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
  invariant(config.schemaVersion === 3, "VALIDATION_FAILED", "schemaVersion must be 3");
  invariant(config.service.host === "127.0.0.1" || config.service.host === "::1", "VALIDATION_FAILED", "service.host must be a loopback address");
  invariant(Number.isInteger(config.service.port) && config.service.port >= 1 && config.service.port <= 65535, "VALIDATION_FAILED", "service.port is invalid");
  invariant(config.scheduler.maxActiveAgentRuns === 1, "VALIDATION_FAILED", "scheduler.maxActiveAgentRuns must be 1");
  invariant(config.scheduler.maxActiveWorkers === 1, "VALIDATION_FAILED", "scheduler.maxActiveWorkers must be 1");
  invariant(config.scheduler.allowWorkerSpawnSubagent === false, "VALIDATION_FAILED", "Worker subagents must remain disabled");
  invariant(config.supervisor.maxWorkItemsPerDecision === 1, "VALIDATION_FAILED", "Supervisor may create exactly one Work Item per decision");
  invariant(config.managedProcess.maxActive === 1, "VALIDATION_FAILED", "managedProcess.maxActive must be 1");
  invariant(config.sandbox.failOpen === false, "VALIDATION_FAILED", "sandbox.failOpen must be false");
  invariant(config.permissions.approvals.allowPermanentGlobalGrant === false, "VALIDATION_FAILED", "Permanent global grants are forbidden");
  for (const key of ["dataDir", "stateDir", "cacheDir", "workspaceRoot"]) {
    invariant(isAbsolute(config.paths[key]), "VALIDATION_FAILED", `paths.${key} must be absolute`);
  }
  invariant(isAbsolute(config.service.tokenFile), "VALIDATION_FAILED", "service.tokenFile must be absolute");
  invariant(config.worker.defaultBudget.timeLimitSeconds > 0, "VALIDATION_FAILED", "Worker time limit must be positive");
  invariant(config.direction.maxFailures > 0, "VALIDATION_FAILED", "direction.maxFailures must be positive");
  invariant(Array.isArray(config.pi.extraExtensions) && config.pi.extraExtensions.length <= 8, "VALIDATION_FAILED", "pi.extraExtensions must be an array of at most 8 trusted extension paths");
  for (const path of config.pi.extraExtensions) invariant(typeof path === "string" && isAbsolute(path), "VALIDATION_FAILED", "Every pi.extraExtensions entry must be an absolute path");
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
  if (environment.PI_WORK_PI_EXECUTABLE) config.pi.executable = environment.PI_WORK_PI_EXECUTABLE;
  config.meta = {
    projectRoot: PROJECT_ROOT,
    configPath: explicitPath ? resolve(explicitPath) : null,
  };
  return validateConfig(config);
}

export function redactConfig(config) {
  const redacted = structuredClone(config);
  if (redacted.service) redacted.service.tokenFile = "<redacted-path>";
  return redacted;
}

export { DEFAULT_PATH, PROJECT_ROOT };
