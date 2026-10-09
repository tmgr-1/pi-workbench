import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { authorizeGrant, grantIsEligible } from "./approval-grants.js";

function within(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function commandTokens(command) {
  return command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((token) => token.replace(/^(['"])(.*)\1$/, "$2")) ?? [];
}

export class PermissionBroker {
  constructor(config, store) {
    this.config = config;
    this.store = store;
  }

  async canonicalExisting(path, workspace) {
    const target = isAbsolute(path) ? path : resolve(workspace, path);
    let canonical;
    try {
      canonical = await realpath(target);
    } catch (error) {
      if (error.code === "ENOENT") throw new PiWorkError("NOT_FOUND", "Path does not exist", { details: { path } });
      throw error;
    }
    const metadata = await lstat(canonical);
    invariant(!metadata.isSymbolicLink(), "PERMISSION_DENIED", "Symbolic links are not accepted as final tool targets");
    invariant(metadata.isFile() || metadata.isDirectory(), "PERMISSION_DENIED", "Sockets, devices, FIFOs, and special files are forbidden");
    return canonical;
  }

  async canonicalForCreate(path, workspace) {
    const target = isAbsolute(path) ? resolve(path) : resolve(workspace, path);
    let cursor = target;
    const suffix = [];
    while (true) {
      try {
        const canonical = await realpath(cursor);
        const metadata = await lstat(canonical);
        invariant(metadata.isFile() || metadata.isDirectory(), "PERMISSION_DENIED", "Sockets, devices, FIFOs, and special files are forbidden");
        invariant(!suffix.length || metadata.isDirectory(), "PERMISSION_DENIED", "A new path can only be created beneath a directory");
        return resolve(canonical, ...suffix);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const next = dirname(cursor);
        invariant(next !== cursor, "PERMISSION_DENIED", "Cannot resolve a safe parent directory");
        suffix.unshift(basename(cursor));
        cursor = next;
      }
    }
  }

  async hardDenied(path) {
    const resolved = resolve(path);
    for (const denied of this.config.permissions.hardDeniedPaths) {
      const canonical = resolve(denied);
      if (within(canonical, resolved) || within(resolved, canonical)) return true;
    }
    if (resolved.startsWith("/proc/") || resolved.startsWith("/sys/") || resolved.startsWith("/dev/")) return true;
    return false;
  }

  async decidePath(snapshot, path, access, context = {}) {
    context = { goalId: snapshot.goalId, ...context };
    const canonical = access === "write" ? await this.canonicalForCreate(path, snapshot.workspace) : await this.canonicalExisting(path, snapshot.workspace);
    if (await this.hardDenied(canonical)) return { decision: "DENY", canonical, rule: "hard-denied-path" };
    const roots = access === "write" ? snapshot.writableRoots : snapshot.readableRoots;
    for (const root of roots) {
      const canonicalRoot = await realpath(root).catch(() => resolve(root));
      if (within(canonicalRoot, canonical)) return { decision: "ALLOW", canonical, rule: "snapshot-root" };
    }
    const candidates = snapshot.grants.filter((item) => {
      if (!grantIsEligible(item, context)) return false;
      const scope = item.requestedScope ?? item;
      if (item.type !== `filesystem.${access}` || scope.access !== access || typeof scope.path !== "string") return false;
      const approved = resolve(scope.path);
      return scope.recursive === true ? within(approved, canonical) : approved === canonical;
    }).sort((left, right) => Number(left.grantMode === "once") - Number(right.grantMode === "once"));
    for (const grant of candidates) {
      if (await authorizeGrant(this.store, grant, context)) return { decision: "ALLOW", canonical, rule: "approval-grant", grant };
    }
    return { decision: this.config.permissions.askForUnknownPaths ? "ASK" : "DENY", canonical, rule: "unknown-path" };
  }

  decideCommand(command) {
    const tokens = commandTokens(command);
    const denied = new Set(this.config.permissions.hardDeniedCommands);
    for (const token of tokens) {
      const base = token.split("/").at(-1);
      if (denied.has(base)) return { decision: "DENY", rule: "hard-denied-command", token: base };
    }
    if (/\b(?:docker|podman|nerdctl|ctr)\b/.test(command)) return { decision: "DENY", rule: "container-daemon-command" };
    return { decision: "ALLOW", rule: "sandboxed-shell" };
  }

  async requirePath(context, path, access, reason) {
    const decision = await this.decidePath(context.permission, path, access, context);
    if (decision.decision === "ALLOW") return decision.canonical;
    if (decision.decision === "DENY") throw new PiWorkError("PERMISSION_DENIED", `Path access denied: ${decision.canonical}`, { details: decision });
    const approval = await this.store.requestApproval({
      goalId: context.goalId,
      workItemId: context.workItemId,
      runId: context.runId,
      type: `filesystem.${access}`,
      reason,
      requestedScope: { path: decision.canonical, access, recursive: false },
      proposedAction: `${access} the exact requested path`,
    });
    throw new PiWorkError("APPROVAL_REQUIRED", `Approval is required for ${access}: ${decision.canonical}`, { details: { approvalId: approval.id, action: `${access} ${decision.canonical}` } });
  }
}

export { within, commandTokens };
