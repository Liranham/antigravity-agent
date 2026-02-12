import { config } from "../../config/default.js";

/**
 * Splits a long message into Telegram-safe chunks (max 4096 chars).
 * Tries to split at newline boundaries.
 */
export function splitMessage(text: string): string[] {
  const max = config.telegramMaxMessageLength;
  if (text.length <= max) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= max) {
      chunks.push(remaining);
      break;
    }

    // Try to split at a newline near the limit
    let splitAt = remaining.lastIndexOf("\n", max);
    if (splitAt < max * 0.5) {
      // No good newline break, split at space
      splitAt = remaining.lastIndexOf(" ", max);
    }
    if (splitAt < max * 0.5) {
      // No good break at all, hard split
      splitAt = max;
    }

    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }

  return chunks;
}

/**
 * Wraps code in a Telegram-compatible code block.
 */
export function codeBlock(code: string, language = ""): string {
  return `\`\`\`${language}\n${code}\n\`\`\``;
}

/**
 * Formats a task status update.
 */
export function formatStatus(task: {
  id: string;
  state: string;
  prompt: string;
  totalCostUsd: number;
  startTime: Date;
}): string {
  const elapsed = Math.round((Date.now() - task.startTime.getTime()) / 1000);
  return (
    `Task ${task.id}\n` +
    `State: ${task.state}\n` +
    `Cost: $${task.totalCostUsd.toFixed(4)}\n` +
    `Elapsed: ${elapsed}s\n\n` +
    `"${task.prompt.slice(0, 200)}"`
  );
}

/**
 * Escapes text for Telegram MarkdownV2.
 */
export function escapeMarkdownV2(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}
