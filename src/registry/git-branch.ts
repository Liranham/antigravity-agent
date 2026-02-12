import { execSync } from "child_process";
import { logger } from "../utils/logger.js";

export interface BranchResult {
  success: boolean;
  branchName: string;
  error?: string;
}

export function isGitRepo(dir: string): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", {
      cwd: dir,
      encoding: "utf-8",
      stdio: "pipe",
    });
    return true;
  } catch {
    return false;
  }
}

export function getCurrentBranch(dir: string): string {
  return execSync("git rev-parse --abbrev-ref HEAD", {
    cwd: dir,
    encoding: "utf-8",
    stdio: "pipe",
  }).trim();
}

export function hasUncommittedChanges(dir: string): boolean {
  const status = execSync("git status --porcelain", {
    cwd: dir,
    encoding: "utf-8",
    stdio: "pipe",
  }).trim();
  return status.length > 0;
}

export function createTaskBranch(dir: string, taskId: string): BranchResult {
  const branchName = `antigravity/task-${taskId}`;

  try {
    if (hasUncommittedChanges(dir)) {
      return {
        success: false,
        branchName,
        error: "Working tree has uncommitted changes. Please commit or stash them first.",
      };
    }

    execSync(`git checkout -b "${branchName}"`, {
      cwd: dir,
      encoding: "utf-8",
      stdio: "pipe",
    });

    logger.info({ dir, branchName }, "Task branch created");
    return { success: true, branchName };
  } catch (err: any) {
    logger.error({ err, dir, branchName }, "Failed to create task branch");
    return {
      success: false,
      branchName,
      error: err.message,
    };
  }
}

export function checkoutBranch(dir: string, branchName: string): void {
  try {
    execSync(`git checkout "${branchName}"`, {
      cwd: dir,
      encoding: "utf-8",
      stdio: "pipe",
    });
  } catch (err) {
    logger.error({ err, dir, branchName }, "Failed to checkout branch");
  }
}
