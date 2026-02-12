import { mkdirSync, existsSync } from "fs";
import { resolve } from "path";
import { config } from "../../config/default.js";

/**
 * Creates an isolated sandbox directory for a task.
 */
export function createSandbox(taskId: string): string {
  const dir = resolve(config.sandboxBaseDir, `task-${taskId}`);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Validates that a file path is within the sandbox.
 */
export function isInsideSandbox(filePath: string, sandboxDir: string): boolean {
  const resolved = resolve(filePath);
  const sandboxResolved = resolve(sandboxDir);
  return resolved.startsWith(sandboxResolved);
}
