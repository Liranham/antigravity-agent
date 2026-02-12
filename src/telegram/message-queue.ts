import { Bot } from "grammy";
import { config } from "../../config/default.js";
import { splitMessage } from "./formatter.js";
import { logger } from "../utils/logger.js";

/**
 * Rate-limited outbound message queue for Telegram.
 * Coalesces rapid updates and respects Telegram's rate limits.
 */
export class MessageQueue {
  private queue: Array<{ chatId: number; text: string; parseMode?: "MarkdownV2" | "HTML" }> = [];
  private processing = false;

  constructor(private bot: Bot) {}

  async send(chatId: number, text: string, parseMode?: "MarkdownV2" | "HTML"): Promise<void> {
    const chunks = splitMessage(text);
    for (const chunk of chunks) {
      this.queue.push({ chatId, text: chunk, parseMode });
    }
    this.processQueue();
  }

  private async processQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    while (this.queue.length > 0) {
      const msg = this.queue.shift()!;
      try {
        await this.bot.api.sendMessage(msg.chatId, msg.text, {
          parse_mode: msg.parseMode,
        });
      } catch (err) {
        logger.error({ err, chatId: msg.chatId }, "Failed to send Telegram message");
      }
      // Rate limit
      await new Promise((r) => setTimeout(r, config.telegramRateLimitMs));
    }

    this.processing = false;
  }
}
