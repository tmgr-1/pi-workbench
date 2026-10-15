export function goalDesignControls(design, local = {}) {
  const busy = ["QUEUED", "RUNNING", "STOPPING"].includes(design.status);
  const pending = Boolean(local.pendingAction);
  return {
    busy,
    sendDisabled: busy || pending,
    interruptDisabled: !busy || pending || design.status === "STOPPING" || !design.activeJobId,
    completeDisabled: busy || pending || Boolean(design.workspaceConflict),
    retryDisabled: busy || pending,
  };
}
