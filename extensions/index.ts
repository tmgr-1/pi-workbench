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
  { name: "web-cli-fetch", description: "Fetch bounded untrusted HTTP(S) content from a Brief-allowed domain and create a Context Ref.", parameters: Type.Object({ url: Type.String(), timeoutMs: Type.Optional(Type.Number()) }) },
  { name: "web-cli-search", description: "Search the web through a Brief-allowed search endpoint; results are untrusted external content.", parameters: Type.Object({ query: Type.String(), endpoint: Type.Optional(Type.String()) }) },
  { name: "browser_navigate", description: "Navigate the isolated browser to an allowed public or explicitly allowed URL.", parameters: Type.Object({ url: Type.String() }) },
  { name: "browser_structure", description: "Read a bounded accessibility-tree projection of the current isolated browser page.", parameters: Empty },
  { name: "browser_screenshot", description: "Capture the current isolated browser page as a Context Ref.", parameters: Type.Object({ format: Type.Optional(Type.Union([Type.Literal("png"), Type.Literal("jpeg")])), quality: Type.Optional(Type.Number()), fullPage: Type.Optional(Type.Boolean()) }) },
  { name: "browser_click", description: "Click a CSS-selected element. Submit/send/delete/purchase/auth actions require Approval and do not execute now.", parameters: Type.Object({ selector: Type.String(), action: Type.Optional(Type.String()) }) },
  { name: "browser_input", description: "Request an Approval before entering data into a CSS-selected browser field. The action does not execute in this Run.", parameters: Type.Object({ selector: Type.String(), value: Type.String(), action: Type.Optional(Type.String()) }) },
  { name: "approval_request", description: "Request one exact, bounded permission or external-side-effect Approval. It does not execute the action.", parameters: Type.Object({ type: Type.String(), reason: Type.String(), requestedScope: Type.Object({}, { additionalProperties: true }), risk: Type.Optional(Type.String()), proposedAction: Type.Optional(Type.String()) }) },
  { name: "process_start", description: "Start the one Managed Process only when this Brief explicitly authorizes it.", parameters: Type.Object({ argv: Type.Array(Type.String(), { minItems: 1 }), cwd: Type.String(), purpose: Type.String(), hardTimeoutSeconds: Type.Number(), environment: Type.Optional(Type.Record(Type.String(), Type.String())) }) },
  { name: "checkpoint_write", description: "Persist a machine-readable recovery checkpoint; it is not a semantic Handoff.", parameters: Type.Object({ summary: Type.String(), state: Type.Optional(Type.Object({}, { additionalProperties: true })) }) },
  { name: "handoff_submit", description: "Atomically submit the sole final Worker Handoff. Call exactly once before normal completion.", parameters: Type.Object({ outcome: Type.String(), progressSummary: Type.String(), findings: Type.Array(Type.Object({ claim: Type.String(), status: Type.String(), confidence: Type.String(), evidenceRefs: Type.Array(Type.String()) })), evidenceRefs: Type.Array(Type.String()), failedAttempts: Type.Array(Type.String()), blockers: Type.Array(Type.String()), uncertainties: Type.Optional(Type.Array(Type.String())), pendingApprovalIds: Type.Array(Type.String()), managedProcessId: Type.Optional(Type.Union([Type.String(), Type.Null()])), artifactRefs: Type.Array(Type.String()), workspaceBefore: Type.Optional(Type.Object({}, { additionalProperties: true })), workspaceAfter: Type.Optional(Type.Object({}, { additionalProperties: true })), sideEffects: Type.Array(Type.String()), resourcesToClean: Type.Optional(Type.Array(Type.String())), resourceUsage: Type.Object({}, { additionalProperties: true }) }) },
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
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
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
