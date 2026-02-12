import { Bot, Context, session } from "grammy";
import { config } from "../../config/default.js";
import { logger } from "../utils/logger.js";

export interface BotDeps {
  onNewTask: (chatId: number, text: string) => Promise<void>;
  onUserReply: (chatId: number, text: string) => Promise<void>;
  onStop: (chatId: number) => Promise<void>;
  onStatus: (chatId: number) => Promise<void>;
  onHistory: (chatId: number) => Promise<void>;
}

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(config.telegramBotToken);

  bot.command("start", async (ctx) => {
    await ctx.reply(
      "Antigravity Agent online.\n\n" +
        "Send me a coding task or use:\n" +
        "/newtask <description> — start a new task\n" +
        "/status — check current task\n" +
        "/stop — abort current task\n" +
        "/history — recent tasks"
    );
  });

  bot.command("newtask", async (ctx) => {
    const text = ctx.match;
    if (!text) {
      await ctx.reply("Usage: /newtask <describe what you want to build or fix>");
      return;
    }
    await deps.onNewTask(ctx.chat.id, text);
  });

  bot.command("stop", async (ctx) => {
    await deps.onStop(ctx.chat.id);
  });

  bot.command("status", async (ctx) => {
    await deps.onStatus(ctx.chat.id);
  });

  bot.command("history", async (ctx) => {
    await deps.onHistory(ctx.chat.id);
  });

  // Any non-command message: either a new task or a reply to an agent question
  bot.on("message:text", async (ctx) => {
    await deps.onUserReply(ctx.chat.id, ctx.message.text);
  });

  bot.catch((err) => {
    logger.error({ err: err.error, ctx: err.ctx?.update }, "Bot error");
  });

  return bot;
}
