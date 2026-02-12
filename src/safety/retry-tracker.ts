import { config } from "../../config/default.js";
import { errorFingerprint } from "../utils/error-fingerprint.js";

export type RetryDecision =
  | { action: "continue" }
  | { action: "change_strategy"; fingerprint: string; count: number }
  | { action: "escalate_model"; fingerprint: string; count: number }
  | { action: "ask_human"; fingerprint: string; count: number };

interface ErrorRecord {
  count: number;
  strategyChanges: number;
}

/**
 * Tracks retry attempts per error fingerprint per task.
 * Implements the escalation ladder:
 *   ≤3 retries → continue
 *   3 retries  → change strategy
 *   6 retries  → escalate model (sonnet → opus)
 *   9 retries  → ask human
 */
export class RetryTracker {
  private errors = new Map<string, ErrorRecord>();

  recordError(errorMessage: string): RetryDecision {
    const fp = errorFingerprint(errorMessage);
    const record = this.errors.get(fp) ?? { count: 0, strategyChanges: 0 };
    record.count++;
    this.errors.set(fp, record);

    const maxRetries = config.maxRetriesPerError;

    if (record.count >= maxRetries * 3) {
      return { action: "ask_human", fingerprint: fp, count: record.count };
    }
    if (record.count >= maxRetries * 2) {
      return { action: "escalate_model", fingerprint: fp, count: record.count };
    }
    if (record.count >= maxRetries) {
      return { action: "change_strategy", fingerprint: fp, count: record.count };
    }
    return { action: "continue" };
  }

  reset(): void {
    this.errors.clear();
  }

  getStats(): Map<string, ErrorRecord> {
    return new Map(this.errors);
  }
}
