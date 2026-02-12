import { config } from "../../config/default.js";

export interface BlockResult {
  blocked: boolean;
  reason?: string;
}

/**
 * Checks a shell command against the blocklist of dangerous patterns.
 */
export function checkCommand(command: string): BlockResult {
  for (const { pattern, reason } of config.blockedCommandPatterns) {
    if (pattern.test(command)) {
      return { blocked: true, reason };
    }
  }
  return { blocked: false };
}
