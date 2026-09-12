import { PiWorkError, invariant } from "../core/errors.js";
import { validateSupervisorDecision } from "../domain/validation.js";

export class AgentToolRouter {
  constructor(store, toolService, contextManager) {
    this.store = store;
    this.toolService = toolService;
    this.contextManager = contextManager;
  }

  async execute(name, input, context) {
    if (context.role === "SUPERVISOR") return this.supervisor(name, input ?? {}, context);
    if (context.role === "WORKER") return this.worker(name, input ?? {}, context);
    throw new PiWorkError("PERMISSION_DENIED", "Unknown Agent role");
  }

  async supervisor(name, input, context) {
    switch (name) {
      case "core_goal_read": return this.store.markCoreGoalRead(context.goalId, context.cycleId);
      case "goal_state_read": return this.store.readGoalState(context.goalId);
      case "goal_state_update": return this.store.stageGoalState(context.goalId, context.cycleId, input.markdown);
      case "direction_record": return this.store.stageDirection(context.goalId, context.cycleId, input);
      case "approval_list": return { items: await this.store.listApprovals({ goalId: context.goalId, state: input.state ?? "PENDING" }) };
      case "work_item_propose": {
        const decision = validateSupervisorDecision({
          directionUpdate: input.directionUpdate ?? null,
          decision: "CREATE_WORK_ITEM",
          workItemProposal: input.workItemProposal ?? input,
          humanRequest: null,
        });
        return this.store.commitSupervisorDecision(context.goalId, context.cycleId, decision);
      }
      case "goal_transition_propose": {
        invariant(input.decision !== "CREATE_WORK_ITEM", "VALIDATION_FAILED", "Use work_item_propose for CREATE_WORK_ITEM");
        return this.store.commitSupervisorDecision(context.goalId, context.cycleId, validateSupervisorDecision(input));
      }
      case "context_list":
      case "context_search":
      case "context_open":
      case "context_open_chunk":
      case "context_info":
      case "process_status":
      case "process_log":
      case "process_stop": return this.toolService.execute(name, input, context);
      case "context_pin": {
        const metadata = await this.store.readContext(input.contextId);
        invariant(metadata.goalId === context.goalId, "PERMISSION_DENIED", "Context belongs to another Goal");
        return this.contextManager.pin(context.runId, input.contextId);
      }
      case "context_release": return this.contextManager.release(context.runId, input.contextId);
      default: throw new PiWorkError("PERMISSION_DENIED", `Supervisor tool is not available: ${name}`);
    }
  }

  async worker(name, input, context) {
    // The mandatory final Handoff must remain callable even when the work budget
    // is exhausted; every other Worker tool consumes the frozen hard counter.
    if (name !== "handoff_submit") await this.store.consumeToolBudget(context.workItemId, context.runId, name);
    switch (name) {
      case "handoff_submit": return this.store.publishHandoff(context.workItemId, input);
      case "checkpoint_write": {
        const ref = await this.store.createContext(context.goalId, { workItemId: context.workItemId, sessionId: context.sessionId, kind: "HANDOFF_DETAIL", title: `Checkpoint for ${context.workItemId}`, summary: input.summary ?? "Worker checkpoint", content: JSON.stringify(input, null, 2), source: { runId: context.runId } });
        await this.store.appendEvent("checkpoint.written", { contextId: ref.id }, context);
        return ref;
      }
      case "context_pin": {
        const metadata = await this.store.readContext(input.contextId);
        invariant(metadata.goalId === context.goalId, "PERMISSION_DENIED", "Context belongs to another Goal");
        return this.contextManager.pin(context.runId, input.contextId);
      }
      case "context_release": return this.contextManager.release(context.runId, input.contextId);
      default: return this.toolService.execute(name, input, context);
    }
  }
}
