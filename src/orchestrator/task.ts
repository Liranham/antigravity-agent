import { nanoid } from "nanoid";
import { RetryTracker } from "../safety/retry-tracker.js";
import { CircuitBreaker } from "../safety/circuit-breaker.js";
import type { TaskState, TaskEvent } from "./types.js";

export class Task {
  readonly id: string;
  readonly chatId: number;
  readonly prompt: string;
  readonly startTime: Date;
  readonly retryTracker: RetryTracker;
  readonly circuitBreaker: CircuitBreaker;

  state: TaskState = "received";
  plan?: string;
  events: TaskEvent[] = [];
  totalCostUsd = 0;
  totalTokensIn = 0;
  totalTokensOut = 0;
  endTime?: Date;
  sandboxDir?: string;
  currentModel?: string;
  projectName?: string;
  branchName?: string;
  vaultProjectDir?: string;
  abortController: AbortController;

  // Pending question: when agent asks user, we store the resolver here
  private pendingQuestion: {
    resolve: (answer: string) => void;
    reject: (err: Error) => void;
  } | null = null;

  constructor(chatId: number, prompt: string) {
    this.id = nanoid(8);
    this.chatId = chatId;
    this.prompt = prompt;
    this.startTime = new Date();
    this.retryTracker = new RetryTracker();
    this.circuitBreaker = new CircuitBreaker();
    this.abortController = new AbortController();
  }

  transition(newState: TaskState): void {
    this.addEvent("state_change", { from: this.state, to: newState });
    this.state = newState;
    if (newState === "completed" || newState === "cancelled") {
      this.endTime = new Date();
    }
  }

  addEvent(type: TaskEvent["type"], data: unknown): void {
    this.events.push({ type, timestamp: new Date(), data });
  }

  /** Called when the agent asks the user a question. Returns a promise that resolves when the user replies. */
  waitForUserReply(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.pendingQuestion = { resolve, reject };
    });
  }

  /** Called when the user sends a reply. Resolves the pending question promise. */
  receiveUserReply(text: string): boolean {
    if (this.pendingQuestion) {
      this.pendingQuestion.resolve(text);
      this.pendingQuestion = null;
      return true;
    }
    return false;
  }

  /** Cancel a pending question (e.g., on /stop). */
  cancelPendingQuestion(): void {
    if (this.pendingQuestion) {
      this.pendingQuestion.reject(new Error("Task cancelled"));
      this.pendingQuestion = null;
    }
  }

  get hasPendingQuestion(): boolean {
    return this.pendingQuestion !== null;
  }

  get elapsed(): number {
    const end = this.endTime ?? new Date();
    return end.getTime() - this.startTime.getTime();
  }
}
