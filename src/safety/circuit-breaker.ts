import { config } from "../../config/default.js";
import { errorFingerprint } from "../utils/error-fingerprint.js";

export type CircuitState = "closed" | "open";

interface ToolEvent {
  toolName: string;
  isError: boolean;
  errorMessage?: string;
  timestamp: number;
}

/**
 * Circuit breaker that detects when the agent is stuck in a loop.
 *
 * Trips (opens) when:
 * 1. Same error fingerprint appears ≥ threshold times in the sliding window
 * 2. Same tool called ≥ 10 times consecutively with no other tool in between
 * 3. Total tool calls exceed maxToolCallsPerTask
 */
export class CircuitBreaker {
  private events: ToolEvent[] = [];
  private totalCalls = 0;

  get state(): CircuitState {
    return this.checkState();
  }

  recordEvent(toolName: string, isError: boolean, errorMessage?: string): CircuitState {
    this.totalCalls++;
    this.events.push({
      toolName,
      isError,
      errorMessage,
      timestamp: Date.now(),
    });

    // Keep only the sliding window
    if (this.events.length > config.circuitBreakerWindowSize) {
      this.events = this.events.slice(-config.circuitBreakerWindowSize);
    }

    return this.checkState();
  }

  private checkState(): CircuitState {
    // Check 1: Total calls exceeded
    if (this.totalCalls >= config.maxToolCallsPerTask) {
      return "open";
    }

    // Check 2: Same error fingerprint repeated in window
    const errorFingerprints = this.events
      .filter((e) => e.isError && e.errorMessage)
      .map((e) => errorFingerprint(e.errorMessage!));

    const fpCounts = new Map<string, number>();
    for (const fp of errorFingerprints) {
      fpCounts.set(fp, (fpCounts.get(fp) ?? 0) + 1);
    }
    for (const count of fpCounts.values()) {
      if (count >= config.circuitBreakerThreshold) {
        return "open";
      }
    }

    // Check 3: Same tool ERRORING 10+ times consecutively
    // (Successful consecutive calls are normal — e.g., write_file when building a project)
    if (this.events.length >= 10) {
      const last10 = this.events.slice(-10);
      const allSameAndErroring = last10.every(
        (e) => e.toolName === last10[0].toolName && e.isError
      );
      if (allSameAndErroring) {
        return "open";
      }
    }

    return "closed";
  }

  getTripReason(): string | null {
    if (this.totalCalls >= config.maxToolCallsPerTask) {
      return `Total tool calls (${this.totalCalls}) exceeded limit (${config.maxToolCallsPerTask})`;
    }

    const errorFingerprints = this.events
      .filter((e) => e.isError && e.errorMessage)
      .map((e) => errorFingerprint(e.errorMessage!));

    const fpCounts = new Map<string, number>();
    for (const fp of errorFingerprints) {
      fpCounts.set(fp, (fpCounts.get(fp) ?? 0) + 1);
    }
    for (const [fp, count] of fpCounts) {
      if (count >= config.circuitBreakerThreshold) {
        return `Same error (${fp}) repeated ${count} times in last ${config.circuitBreakerWindowSize} events`;
      }
    }

    if (this.events.length >= 10) {
      const last10 = this.events.slice(-10);
      if (last10.every((e) => e.toolName === last10[0].toolName && e.isError)) {
        return `Tool "${last10[0].toolName}" errored 10+ times consecutively`;
      }
    }

    return null;
  }

  reset(): void {
    this.events = [];
    this.totalCalls = 0;
  }
}
