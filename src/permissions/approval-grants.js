import { sha256 } from "../core/fs.js";

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}

export function scopeHash(value) { return sha256(JSON.stringify(stable(value))); }
export function approvalFingerprint(type, requestedScope) {
  const scope = structuredClone(requestedScope);
  const setKey = type === "network.access" ? "addresses" : type === "web.send" ? "reasons" : null;
  if (setKey && Array.isArray(scope?.[setKey])) scope[setKey] = [...new Set(scope[setKey])].sort();
  return scopeHash({ type, requestedScope: scope });
}

export function grantIsEligible(grant, context = {}) {
  if (context.role && context.role !== "WORKER") return false;
  if (grant.goalId && grant.goalId !== context.goalId) return false;
  if (grant.expiresAt && !(Date.parse(grant.expiresAt) > Date.now())) return false;
  if (grant.grantMode === "once") return Boolean(grant.boundWorkItemId && grant.boundWorkItemId === context.workItemId && !grant.consumedAt);
  return grant.grantMode === undefined || grant.grantMode === null || grant.grantMode === "goal";
}

// Only the host creates this per-invocation object. A model-supplied toolCallId
// cannot replay a used grant. Repeated checks within one operation share a use;
// another operation (including a concurrent one) must consume independently.
export async function authorizeGrant(store, grant, context) {
  if (!grantIsEligible(grant, context)) return false;
  if (grant.grantMode !== "once") return true;
  const use = context.approvalUse;
  if (use?.parent && !use.parent.active) return false;
  if (use?.active && use.grants.has(grant.approvalId)) return use.grants.get(grant.approvalId);
  if (context.approvalProbe) return store.approvalGrantAvailable(grant, context);
  if (!use?.active || !grant.approvalId) return false;
  use.grants.set(grant.approvalId, store.consumeApprovalGrant(grant, context).then(allowed => {
    // Browser URL probes may verify the request just performed. Actual browser
    // requests each have a fresh child invocation, so this cannot authorize a
    // second HTTP action or a later/background request.
    if (allowed && use.parent?.active) use.parent.grants.set(grant.approvalId, Promise.resolve(true));
    return allowed;
  }));
  return use.grants.get(grant.approvalId);
}
