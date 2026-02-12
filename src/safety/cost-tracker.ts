import { config } from "../../config/default.js";
import { logger } from "../utils/logger.js";

/**
 * Tracks API costs per task and per day.
 */
export class CostTracker {
  private taskCosts = new Map<string, number>();
  private dailyCost = 0;
  private dailyResetDate = new Date().toDateString();

  recordCost(taskId: string, costUsd: number): void {
    // Reset daily counter if it's a new day
    const today = new Date().toDateString();
    if (today !== this.dailyResetDate) {
      this.dailyCost = 0;
      this.dailyResetDate = today;
    }

    const current = this.taskCosts.get(taskId) ?? 0;
    this.taskCosts.set(taskId, current + costUsd);
    this.dailyCost += costUsd;
  }

  getTaskCost(taskId: string): number {
    return this.taskCosts.get(taskId) ?? 0;
  }

  getDailyCost(): number {
    return this.dailyCost;
  }

  isTaskOverBudget(taskId: string): boolean {
    return this.getTaskCost(taskId) >= config.maxBudgetPerTaskUsd;
  }

  isDailyOverBudget(): boolean {
    return this.dailyCost >= config.maxBudgetPerDayUsd;
  }

  checkBudget(taskId: string): { allowed: boolean; reason?: string } {
    if (this.isDailyOverBudget()) {
      return {
        allowed: false,
        reason: `Daily budget exceeded: $${this.dailyCost.toFixed(4)} / $${config.maxBudgetPerDayUsd}`,
      };
    }
    if (this.isTaskOverBudget(taskId)) {
      return {
        allowed: false,
        reason: `Task budget exceeded: $${this.getTaskCost(taskId).toFixed(4)} / $${config.maxBudgetPerTaskUsd}`,
      };
    }
    return { allowed: true };
  }

  getReport(): string {
    const lines = [`Daily total: $${this.dailyCost.toFixed(4)} / $${config.maxBudgetPerDayUsd}`];
    for (const [taskId, cost] of this.taskCosts) {
      lines.push(`  Task ${taskId}: $${cost.toFixed(4)}`);
    }
    return lines.join("\n");
  }
}
