export type TaskState =
  | "received"
  | "clarifying"
  | "planning"
  | "awaiting_approval"
  | "executing"
  | "completed"
  | "cancelled"
  | "escalated";

export interface TaskEvent {
  type: "state_change" | "tool_call" | "error" | "user_message" | "agent_message" | "cost_update" | "branch_created";
  timestamp: Date;
  data: unknown;
}
