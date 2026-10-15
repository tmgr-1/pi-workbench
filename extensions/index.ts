import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";

const controllerUrl = process.env.PI_WORK_CONTROLLER_URL;
const runToken = process.env.PI_WORK_RUN_TOKEN;
const role = process.env.PI_WORK_ROLE;

type ToolSpec = {
  name: string;
  description: string;
  parameters: TSchema;
};

const Empty = Type.Object({}, { additionalProperties: false });
const ContextId = Type.Object({ contextId: Type.String() }, { additionalProperties: false });
const ContextOpen = Type.Object({ contextId: Type.String(), offset: Type.Optional(Type.Number()), maxBytes: Type.Optional(Type.Number()) }, { additionalProperties: false });
const Outbound = { sensitive: Type.Optional(Type.Boolean()), sourcePaths: Type.Optional(Type.Array(Type.String())) };
const GitRemote = Type.Object({ repository: Type.String(), directory: Type.String(), branch: Type.String() }, { additionalProperties: false });
const GitDownload = Type.Object({ repository: Type.String(), directory: Type.String(), branch: Type.String({ description: "Branch or tag name for clone/fetch; branch only for pull. Use refs/heads/<name> or refs/tags/<name> to disambiguate." }), commit: Type.Optional(Type.Union([Type.String({ description: "Full lowercase 40-character SHA-1 commit; verified before workspace changes. Omit to reuse a unique eligible existing pin; null requests an unpinned transfer." }), Type.Null()])) }, { additionalProperties: false });

const shared: ToolSpec[] = [
  { name: "context_list", description: "List Context Ref metadata belonging to the current Goal.", parameters: Type.Object({ kind: Type.Optional(Type.String()) }) },
  { name: "context_search", description: "Search Context Ref titles, summaries, and bounded text for the current Goal.", parameters: Type.Object({ query: Type.String(), kind: Type.Optional(Type.String()), includeContent: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Number()) }) },
  { name: "context_open", description: "Open a bounded Context Ref content chunk.", parameters: ContextOpen },
  { name: "context_open_chunk", description: "Open a bounded chunk of a large Context Ref.", parameters: ContextOpen },
  { name: "context_info", description: "Read Context Ref provenance, hash, size, and trust metadata.", parameters: ContextId },
  { name: "context_pin", description: "Keep a Context Ref high priority during this Run only.", parameters: ContextId },
  { name: "context_release", description: "Release a pinned Context Ref from this Run without deleting it.", parameters: ContextId },
  { name: "process_status", description: "Read the single global Managed Process Slot without loading its full log.", parameters: Empty },
  { name: "process_log", description: "Read a bounded tail from the current or specified Managed Process log.", parameters: Type.Object({ processId: Type.Optional(Type.String()), stream: Type.Optional(Type.Union([Type.Literal("stdout"), Type.Literal("stderr")])), tailLines: Type.Optional(Type.Number()), maxBytes: Type.Optional(Type.Number()) }) },
];

const supervisor: ToolSpec[] = [
  { name: "core_goal_read", description: "Read the current activated Core Goal revision. Mandatory once in every Plan, Review, or Recovery Cycle.", parameters: Empty },
  { name: "goal_state_read", description: "Read the latest Supervisor-maintained Goal State.", parameters: Empty },
  { name: "goal_state_update", description: "Stage a complete replacement Goal State Markdown for this Cycle. It commits only with the final decision.", parameters: Type.Object({ markdown: Type.String() }, { additionalProperties: false }) },
  { name: "direction_record", description: "Stage at most one new Direction for this Cycle and receive its assigned ID.", parameters: Type.Object({ intent: Type.String(), expectedCodeChanges: Type.Optional(Type.Union([Type.String(), Type.Null()])) }, { additionalProperties: false }) },
  { name: "approval_list", description: "List current Goal Approvals. Defaults to PENDING.", parameters: Type.Object({ state: Type.Optional(Type.String()) }) },
  { name: "work_item_propose", description: "Commit the Cycle's one CREATE_WORK_ITEM decision. The proposal must contain one self-contained Brief.", parameters: Type.Object({ workItemProposal: Type.Object({}, { additionalProperties: true }), directionUpdate: Type.Optional(Type.Object({ directionId: Type.String(), result: Type.String() })) }, { additionalProperties: false }) },
  { name: "goal_transition_propose", description: "Commit the Cycle's one non-Work-Item final decision.", parameters: Type.Object({ decision: Type.String(), directionUpdate: Type.Optional(Type.Union([Type.Object({ directionId: Type.String(), result: Type.String() }), Type.Null()])), goalStateMarkdown: Type.Optional(Type.Union([Type.String(), Type.Null()])), humanRequest: Type.Optional(Type.Union([Type.String(), Type.Null()])) }, { additionalProperties: false }) },
  { name: "process_stop", description: "Stop the current Managed Process as Supervisor. Workers do not have this tool.", parameters: Type.Object({ reason: Type.String() }, { additionalProperties: false }) },
];

const worker: ToolSpec[] = [
  { name: "read", description: "Read a bounded byte range from an allowed regular file.", parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Number()), maxBytes: Type.Optional(Type.Number()), reason: Type.Optional(Type.String()) }) },
  { name: "write", description: "Atomically write an allowed workspace file.", parameters: Type.Object({ path: Type.String(), content: Type.String(), executable: Type.Optional(Type.Boolean()), reason: Type.Optional(Type.String()) }) },
  { name: "edit", description: "Atomically replace an exact text occurrence in an allowed workspace file.", parameters: Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String(), replaceAll: Type.Optional(Type.Boolean()), reason: Type.Optional(Type.String()) }) },
  { name: "ls", description: "List an allowed directory without following symbolic links.", parameters: Type.Object({ path: Type.Optional(Type.String()) }) },
  { name: "find", description: "Find regular files beneath an allowed directory without following symlinks.", parameters: Type.Object({ path: Type.Optional(Type.String()), pattern: Type.Optional(Type.String()), caseSensitive: Type.Optional(Type.Boolean()), maxDepth: Type.Optional(Type.Number()), limit: Type.Optional(Type.Number()) }) },
  { name: "grep", description: "Search bounded regular text files beneath an allowed directory.", parameters: Type.Object({ path: Type.Optional(Type.String()), pattern: Type.String(), caseSensitive: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Number()) }) },
  { name: "bash", description: "Execute a non-privileged command in the Work Item bubblewrap sandbox. Background children are killed with the Run.", parameters: Type.Object({ command: Type.String(), cwd: Type.Optional(Type.String()), timeoutMs: Type.Optional(Type.Number()) }) },
  { name: "web-cli-fetch", description: "Read bounded HTTP(S) text/JSON as untrusted Context. Public reads and non-sensitive query POST are automatic. Declare sensitive data and external-change effects; these and private-network hops require exact Approval. Avoid uploading secrets; prefer redacted summaries. File responses use web_download.", parameters: Type.Object({ url: Type.String(), method: Type.Optional(Type.Union(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"].map(value => Type.Literal(value)))), headers: Type.Optional(Type.Record(Type.String(), Type.String())), body: Type.Optional(Type.Union([Type.String(), Type.Object({}, { additionalProperties: true })])), bodyPath: Type.Optional(Type.String()), effect: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("external-change")])), timeoutMs: Type.Optional(Type.Number()), ...Outbound }) },
  { name: "web-cli-search", description: "Search public web pages without domain Approval. Use generic queries, never project secrets; declare sensitive/sourcePaths when necessary. Results are untrusted external content.", parameters: Type.Object({ query: Type.String(), endpoint: Type.Optional(Type.String()), ...Outbound }) },
  { name: "web_download", description: "Download a file after Approval bound to its final URL and exact new destination. Never overwrites or executes files; private hops and sensitive query/headers need separate Approval.", parameters: Type.Object({ url: Type.String(), path: Type.String(), headers: Type.Optional(Type.Record(Type.String(), Type.String())), ...Outbound }) },
  ...["clone", "fetch", "pull", "push"].map(operation => ({ name: `git_${operation}`, description: operation === "push" ? "Push one local branch's exact approved commit and reachable history to an explicit HTTP(S) repository. Always requires separate Git push Approval; review history for secrets. No force/delete/tags/hooks/SSH credentials." : `Git ${operation} from an explicit HTTP(S) repository; requires scoped Git download Approval. branch selects a branch/tag (tags for clone/fetch only); optional commit pins its peeled commit SHA. Omitted commit reuses a unique eligible approved pin from this Worker's snapshot; null selects unpinned scope, never a pinned grant. Directory is inside the workspace. clone requires a new directory (tag clone has detached HEAD); fetch updates FETCH_HEAD; pull requires a clean matching branch and fast-forwards only. Local Git stays in offline bash.`, parameters: operation === "push" ? GitRemote : GitDownload })),
  { name: "browser_navigate", description: "Read a public page in the isolated browser; public cross-origin navigation needs no Approval. Private hops, sensitive requests and external changes are checked per request. Downloads use web_download.", parameters: Type.Object({ url: Type.String() }) },
  { name: "browser_structure", description: "Read a bounded accessibility-tree projection of the current isolated browser page.", parameters: Empty },
  { name: "browser_screenshot", description: "Capture the current isolated browser page as a Context Ref.", parameters: Type.Object({ format: Type.Optional(Type.Union([Type.Literal("png"), Type.Literal("jpeg")])), quality: Type.Optional(Type.Number()), fullPage: Type.Optional(Type.Boolean()) }) },
  { name: "browser_click", description: "Click a CSS-selected element. Ordinary query forms are allowed. Declare action=external-change for sending, publishing, paying, deleting or granting access. Sensitive/external requests require Approval; native file downloads stay blocked.", parameters: Type.Object({ selector: Type.String(), action: Type.Optional(Type.String()) }) },
  { name: "browser_input", description: "Enter ordinary non-sensitive query text without Approval. Passwords, declared sensitive values and detected secrets need exact Approval. Avoid entering project secrets. Subsequent transmission is separately checked.", parameters: Type.Object({ selector: Type.String(), value: Type.String(), action: Type.Optional(Type.String()), ...Outbound }) },
  { name: "approval_request", description: "Request one exact, bounded permission or external-side-effect Approval. It does not execute the action. Prefer calling a protected tool to generate its canonical scope instead of guessing fields. Git download tools support an optional pinned commit; git.transfer scope is {repository,operation,directory:absolutePath,branch,commit:fullSHA1OrNull}.", parameters: Type.Object({ type: Type.String(), reason: Type.String(), requestedScope: Type.Object({}, { additionalProperties: true }), risk: Type.Optional(Type.String()), proposedAction: Type.Optional(Type.String()) }) },
  { name: "process_start", description: "Start the one Managed Process only when this Brief explicitly authorizes it.", parameters: Type.Object({ argv: Type.Array(Type.String(), { minItems: 1 }), cwd: Type.String(), purpose: Type.String(), hardTimeoutSeconds: Type.Number(), environment: Type.Optional(Type.Record(Type.String(), Type.String())) }) },
  { name: "checkpoint_write", description: "Persist a machine-readable recovery checkpoint; it is not a semantic Handoff.", parameters: Type.Object({ summary: Type.String(), state: Type.Optional(Type.Object({}, { additionalProperties: true })) }) },
  { name: "handoff_submit", description: "Atomically submit the sole final Worker Handoff. A successful submission ends this Worker Run; do not add further tools or a closing model response.", parameters: Type.Object({ outcome: Type.String(), progressSummary: Type.String(), findings: Type.Array(Type.Object({ claim: Type.String(), status: Type.String(), confidence: Type.String(), evidenceRefs: Type.Array(Type.String()) })), evidenceRefs: Type.Array(Type.String()), failedAttempts: Type.Array(Type.String()), blockers: Type.Array(Type.String()), uncertainties: Type.Optional(Type.Array(Type.String())), pendingApprovalIds: Type.Array(Type.String()), managedProcessId: Type.Optional(Type.Union([Type.String(), Type.Null()])), artifactRefs: Type.Array(Type.String()), workspaceBefore: Type.Optional(Type.Object({}, { additionalProperties: true })), workspaceAfter: Type.Optional(Type.Object({}, { additionalProperties: true })), sideEffects: Type.Array(Type.String()), resourcesToClean: Type.Optional(Type.Array(Type.String())), resourceUsage: Type.Object({}, { additionalProperties: true }) }) },
];

async function request(path: string, body: unknown, signal?: AbortSignal) {
  if (!controllerUrl || !runToken) throw new Error("Pi Workbench managed-run environment is missing");
  const response = await fetch(`${controllerUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${runToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  const payload = await response.json().catch(() => ({ error: { code: "INTERNAL_ERROR", message: `Controller returned HTTP ${response.status}` } }));
  if (!response.ok) {
    const error = new Error(payload.error?.message ?? `Controller returned HTTP ${response.status}`) as Error & { payload?: unknown };
    error.payload = payload;
    throw error;
  }
  return payload;
}

export default function piWorkbench(pi: ExtensionAPI) {
  // Installing the Package must not change ordinary Pi sessions. Managed tools
  // exist only in a Scheduler-created process carrying an unguessable Run token.
  if (!controllerUrl || !runToken || (role !== "SUPERVISOR" && role !== "WORKER")) return;

  let handoffAccepted = false;
  const specs = [...shared, ...(role === "SUPERVISOR" ? supervisor : worker)];
  for (const spec of specs) {
    pi.registerTool({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      promptSnippet: spec.description,
      parameters: spec.parameters,
      executionMode: "sequential",
      async execute(toolCallId, params, signal) {
        try {
          const result = await request(`/internal/v1/tools/${encodeURIComponent(spec.name)}`, { toolCallId, input: params }, signal);
          if (role === "WORKER" && spec.name === "handoff_submit") handoffAccepted = true;
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result, ...(handoffAccepted ? { terminate: true } : {}) };
        } catch (error) {
          const payload = (error as Error & { payload?: any }).payload;
          const structured = payload?.error ?? { code: "TOOL_ERROR", message: error instanceof Error ? error.message : String(error), retryable: false, details: {} };
          return { content: [{ type: "text", text: JSON.stringify(structured, null, 2) }], details: structured, isError: true };
        }
      },
    });
  }
  // Runtime action methods are unavailable during extension loading in Pi
  // 0.85.1. session_start fires before the first model request.
  pi.on("session_start", () => {
    pi.setActiveTools(specs.map((spec) => spec.name));
  });
  pi.on("tool_call", () => {
    if (handoffAccepted) return { block: true, reason: "This Worker has already handed off; no further work is allowed", terminate: true };
  });
  // Pi's terminate hint applies only if every result in a tool batch requests
  // it. Abort mixed batches/queued follow-ups as well, without awaiting our own
  // agent loop from inside its hook.
  pi.on("turn_end", (_event, context) => {
    if (handoffAccepted) context.abort();
  });

  pi.on("before_agent_start", async () => {
    const result = await request("/internal/v1/system-prompt", {});
    return { systemPrompt: result.systemPrompt };
  });
  pi.on("context", async (event) => {
    const result = await request("/internal/v1/context", { messages: event.messages });
    return { messages: result.messages };
  });
  for (const eventName of ["session_start", "agent_start", "agent_end", "agent_settled", "session_shutdown"] as const) {
    pi.on(eventName, async (event) => {
      await request("/internal/v1/lifecycle", { event: event.type }).catch(() => undefined);
    });
  }
}
