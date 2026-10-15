export function jobReasons(job) {
  return [...new Set([job.reason, ...(job.reasons ?? [])].filter(reason => typeof reason === "string" && reason.length))];
}

// Only pending normal Reviews share a delivery batch. A running Review owns
// an immutable batch; Recovery Reviews and different Work Items stay separate.
export function coalescePendingReviews(queue) {
  const batches = new Map();
  let changed = false;
  for (const job of queue.jobs) {
    if (job.type !== "SUPERVISOR_REVIEW" || job.state !== "PENDING") continue;
    const key = JSON.stringify([job.goalId, job.workItemId ?? null]);
    const reasons = jobReasons(job);
    if (JSON.stringify(job.reasons) !== JSON.stringify(reasons)) { job.reasons = reasons; changed = true; }
    const batch = batches.get(key);
    if (!batch) { batches.set(key, job); continue; }
    batch.reasons = [...new Set([...batch.reasons, ...reasons])];
    batch.priority = Math.max(batch.priority, job.priority);
    if (job.readySince < batch.readySince) batch.readySince = job.readySince;
    job.state = "CANCELED";
    job.finishedAt = new Date().toISOString();
    job.details = { reason: "review-notifications-merged", mergedIntoJobId: batch.id };
    changed = true;
  }
  return changed;
}
