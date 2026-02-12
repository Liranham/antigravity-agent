import { createHash } from "crypto";

/**
 * Produces a stable hash from an error message by stripping
 * line numbers, file paths, and variable data so that
 * "the same error" produces the same fingerprint.
 */
export function errorFingerprint(error: string): string {
  const normalized = error
    // Strip file paths
    .replace(/\/[\w./-]+/g, "<path>")
    // Strip line:col numbers
    .replace(/:\d+:\d+/g, ":<line>")
    .replace(/line \d+/gi, "line <n>")
    // Strip hex addresses
    .replace(/0x[0-9a-f]+/gi, "<addr>")
    // Strip timestamps
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/g, "<time>")
    // Collapse whitespace
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}
