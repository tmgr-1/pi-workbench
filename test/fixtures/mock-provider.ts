import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFile, writeFile } from "node:fs/promises";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";

let sequence = 0;

function textOf(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content.filter((part: any) => part?.type === "text").map((part: any) => part.text).join("\n");
}

function resultJson(message: any): any {
  try { return JSON.parse(textOf(message)); } catch { return {}; }
}

function resident(context: Context): string {
  return context.messages.map(textOf).find((text) => text.includes("PI WORKBENCH RESIDENT CONTEXT")) ?? "";
}

function decision(context: Context): { type: "text"; text: string } | { type: "tool"; name: string; arguments: any } {
  const last: any = context.messages.at(-1);
  const role = process.env.PI_WORK_ROLE;
  const residentText = resident(context);
  const cycleType = residentText.match(/Cycle: .* \(([^)]+)\)/)?.[1] ?? "GOAL_DESIGN";

  if (role === "WORKER") {
    if (last?.role !== "toolResult") {
      return { type: "tool", name: "write", arguments: { path: "mock-result.txt", content: "Pi Workbench deterministic Worker completed.\n", reason: "E2E fixture output" } };
    }
    if (last.toolName === "write") {
      return {
        type: "tool",
        name: "handoff_submit",
        arguments: {
          outcome: "LOCAL_OBJECTIVE_REACHED",
          progressSummary: "Created and verified the deterministic E2E artifact.",
          findings: [{ claim: "mock-result.txt was written by the controlled Worker tool", status: "OBSERVED", confidence: "HIGH", evidenceRefs: [] }],
          evidenceRefs: [], failedAttempts: [], blockers: [], uncertainties: [], pendingApprovalIds: [], managedProcessId: null,
          artifactRefs: ["mock-result.txt"], workspaceBefore: {}, workspaceAfter: {}, sideEffects: ["Created mock-result.txt"], resourcesToClean: [],
          resourceUsage: { provider: "pi-work-mock", turns: 2 },
        },
      };
    }
    return { type: "text", text: "Worker Handoff submitted." };
  }

  if (cycleType === "GOAL_DESIGN") {
    const currentPrompt = [...context.messages].reverse().map(textOf).find((text) => text.includes("Current editable Core Goal draft")) ?? "";
    const checksum = currentPrompt.includes("Include a checksum") ? "- Include a checksum in the result.\n" : "";
    return { type: "text", text: JSON.stringify({ assistantMessage: checksum ? "已加入 checksum 验收条件，可以继续讨论或完成设计。" : "已生成第一版草稿，请检查范围和验收条件。", markdown: `# Core Goal\n\n## Outcome\n\nCreate a deterministic verified artifact.\n\n## Constraints\n\n- Stay inside the selected workspace.\n\n## Acceptance\n\n- mock-result.txt exists and the Worker Handoff is reviewed.\n${checksum}` }) };
  }
  if (last?.role !== "toolResult") return { type: "tool", name: "core_goal_read", arguments: {} };
  if (cycleType === "PLAN") {
    if (last.toolName === "core_goal_read") return { type: "tool", name: "direction_record", arguments: { intent: "Create and verify the deterministic artifact", expectedCodeChanges: "mock-result.txt" } };
    if (last.toolName === "direction_record") {
      const directionId = resultJson(last).id;
      return {
        type: "tool",
        name: "work_item_propose",
        arguments: {
          workItemProposal: {
            schemaVersion: 3,
            role: "IMPLEMENTER",
            purpose: "Create the deterministic E2E artifact through controlled tools",
            directionId,
            scope: ["Write mock-result.txt in the Goal workspace"],
            exclusions: ["No external network or system changes"],
            localExitCriteria: ["mock-result.txt exists"],
            returnContract: ["Submit one structured Handoff"],
            contextRefs: [], requestedCapabilities: [], allowManagedProcessStart: false, processStartConstraints: null, budgetHint: { maxTurns: 2 },
          },
        },
      };
    }
    return { type: "text", text: "Plan decision committed." };
  }
  if (cycleType === "REVIEW") {
    if (last.toolName === "core_goal_read") return { type: "tool", name: "goal_state_update", arguments: { markdown: "# Goal State\n\nDeterministic artifact completed and reviewed.\n" } };
    if (last.toolName === "goal_state_update") {
      const directionId = residentText.match(/Current Direction: (dir_[0-9A-Z]+)/)?.[1];
      return { type: "tool", name: "goal_transition_propose", arguments: { decision: "NO_ACTION", directionUpdate: directionId ? { directionId, result: "SUCCEEDED" } : null, goalStateMarkdown: null, humanRequest: null } };
    }
    return { type: "text", text: "Review decision committed." };
  }
  if (last.toolName === "core_goal_read") return { type: "tool", name: "goal_transition_propose", arguments: { decision: "REQUIRE_MANUAL_REVIEW", directionUpdate: null, goalStateMarkdown: null, humanRequest: "Recovery fixture requested review." } };
  return { type: "text", text: "Recovery decision committed." };
}

function streamMock(model: Model<any>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(async () => {
    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "pending",
      timestamp: Date.now(),
    };
    try {
      if (process.env.PI_WORK_ROLE === "WORKER") await appendFile(".mock-worker-model-calls", "model call\n");
      stream.push({ type: "start", partial: output });
      if (options?.signal?.aborted) throw new Error("aborted");
      const designPrompt = [...context.messages].reverse().map(textOf).find(text => text.includes("Current editable Core Goal draft")) ?? "";
      if (designPrompt.includes("E2E_WAIT_FOR_INTERRUPT") && !designPrompt.includes("E2E_FINISH_AFTER_INTERRUPT")) {
        await writeFile(".mock-design-waiting", "isolated mock provider waiting for cancellation\n");
        await new Promise((resolve, reject) => {
          if (!options?.signal) { reject(new Error("mock cancellation signal missing")); return; }
          if (options.signal.aborted) reject(new Error("aborted"));
          else options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
      const next = decision(context);
      if (next.type === "tool") {
        const toolCall = { type: "toolCall" as const, id: `mock-tool-${++sequence}`, name: next.name, arguments: next.arguments };
        output.content.push(toolCall);
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: output });
        stream.push({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(next.arguments), partial: output });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: output });
        output.stopReason = "toolUse";
      } else {
        const block = { type: "text" as const, text: next.text };
        output.content.push(block);
        stream.push({ type: "text_start", contentIndex: 0, partial: output });
        stream.push({ type: "text_delta", contentIndex: 0, delta: next.text, partial: output });
        stream.push({ type: "text_end", contentIndex: 0, content: next.text, partial: output });
        output.stopReason = "stop";
      }
      stream.push({ type: "done", reason: output.stopReason, message: output });
      stream.end();
    } catch (error) {
      output.stopReason = options?.signal?.aborted ? "aborted" : "error";
      output.errorMessage = error instanceof Error ? error.message : String(error);
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
    }
  });
  return stream;
}

export default function mockProvider(pi: ExtensionAPI) {
  pi.registerProvider("pi-work-mock", {
    baseUrl: "http://127.0.0.1/pi-work-mock",
    api: "openai-completions",
    apiKey: "deterministic-test-key",
    models: [{ id: "deterministic", name: "Pi Workbench deterministic test model", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 4096 }],
    streamSimple: streamMock,
  });
}
