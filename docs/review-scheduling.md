# Review scheduling

English | [简体中文](review-scheduling.zh-CN.md) · [Documentation index](README.md)

## What is a Review?

A Review is one Supervisor round that examines a Work Item's result and current Goal information, then commits a decision. It is not another Worker execution.

For example, two approval decisions and a Worker Handoff can arrive while that Worker is still running. They are three notifications, not necessarily three independent Reviews. The scheduler combines pending normal Reviews for the same Goal and Work Item into one batch, preserving every notification, the oldest ready time, and the highest priority. Different Goals, different Work Items, and Recovery Reviews remain separate.

The resulting Review receives the complete Brief and Handoff whenever a Handoff exists, even if the batch's original reason was an approval decision. Its Cycle records every queued trigger and the approval decisions, user messages, and Handoff captured at the input boundary.

## New information during a Review

A running Review's batch is immutable. New notifications join a separate pending batch for the next round; they are not silently appended to the running model's input or discarded when that round finishes.

After a structured decision is committed, recorded input receipts prove which immutable notifications were handled. A pending replay of those approval, Handoff, or message notifications is skipped without another model call or Cycle charge. A later, previously uncaptured decision remains pending. Failed or unfinished Cycles do not acknowledge notifications.

Unknown/manual reasons remain reviewable. A Process ID can report multiple state changes, so that ID alone never proves that a later process notification is stale. Pending process notifications can still share a Review batch.

## Example

1. Approval A, approval B, and Handoff A arrive before the Review starts.
2. One Review sees all three and creates Worker B.
3. Worker B can run next; two redundant old Reviews do not run first.
4. If a genuinely new approval arrives after the Review's input boundary, a follow-up Review remains queued.

Only actual committed Supervisor Cycles count against the configured Goal limits. Canceled merged jobs remain queue history, not additional Cycles.

## Upgrade behavior

Use the normal [update workflow](installation.md#reinstalling-or-updating), then restart the service. Existing Goals and source records are preserved. Pending old reason-only jobs are coalesced at dispatch; known handled triggers in committed historical Cycles are skipped. Old records without complete receipts prove only their explicit triggers: uncertain notifications are kept for one Review rather than guessed away using timestamps or model summaries. No manual queue edits, Goal recreation, or automatic Goal resumption are required.

This change does not alter Worker budget enforcement or the separate issue where post-Handoff model cleanup can hit a turn limit.
