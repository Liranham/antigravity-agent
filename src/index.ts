import { Bot } from "grammy";
import { createServer } from "node:http";
import { Orchestrator } from "./orchestrator/orchestrator.js";
import { config } from "../config/default.js";
import { logger } from "./utils/logger.js";

async function main() {
  logger.info("Starting Antigravity Agent...");

  const bot = new Bot(config.telegramBotToken);
  const orchestrator = new Orchestrator(bot);

  // Debug: log every incoming update
  bot.use(async (ctx, next) => {
    logger.info({ updateId: ctx.update.update_id, type: ctx.updateType, text: ctx.message?.text?.slice(0, 80) }, "Incoming update");
    await next();
  });

  // Commands
  bot.command("start", (ctx) =>
    ctx.reply(
      "Antigravity Agent online.\n\n" +
        "Just talk to me in plain English, or use shortcuts:\n" +
        "/newtask <description> — start a new task\n" +
        "/status — check current task\n" +
        "/stop — abort current task\n" +
        "/history — recent tasks\n" +
        "/addproject <name> <path> — register a project\n" +
        "/removeproject <name> — unregister a project\n" +
        "/projects — list registered projects"
    )
  );

  bot.command("newtask", async (ctx) => {
    const text = ctx.match;
    if (!text) {
      await ctx.reply("Usage: /newtask <describe what you want to build or fix>");
      return;
    }
    await orchestrator.handleNewTask(ctx.chat.id, text);
  });

  bot.command("stop", (ctx) => orchestrator.handleStop(ctx.chat.id));
  bot.command("status", (ctx) => orchestrator.handleStatus(ctx.chat.id));
  bot.command("history", (ctx) => orchestrator.handleHistory(ctx.chat.id));

  bot.command("addproject", async (ctx) => {
    const text = ctx.match;
    if (!text) {
      await ctx.reply("Usage: /addproject <name> <path>");
      return;
    }
    await orchestrator.handleAddProject(ctx.chat.id, `add project ${text}`);
  });

  bot.command("removeproject", async (ctx) => {
    const text = ctx.match;
    if (!text) {
      await ctx.reply("Usage: /removeproject <name>");
      return;
    }
    await orchestrator.handleRemoveProject(ctx.chat.id, `remove project ${text}`);
  });

  bot.command("projects", (ctx) => orchestrator.handleListProjects(ctx.chat.id));

  // Any non-command text message → either a reply to agent question or a new task
  bot.on("message:text", (ctx) =>
    orchestrator.handleUserReply(ctx.chat.id, ctx.message.text)
  );

  bot.catch((err) => {
    logger.error({ err: err.error }, "Bot error");
  });

  // Graceful shutdown for PM2 and manual stops
  const shutdown = () => {
    logger.info("Shutting down gracefully...");
    bot.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  // Minimal HTTP server for Render free-tier health checks
  const port = parseInt(process.env.PORT || "10000", 10);
  createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
  }).listen(port, () => {
    logger.info({ port }, "Health-check server listening");
  });

  logger.info("Bot starting in long-polling mode...");
  bot.start({
    onStart: (info) => {
      logger.info({ username: info.username }, "Bot is running! Send it a message on Telegram.");
    },
  });
}

main().catch((err) => {
  logger.fatal({ err }, "Fatal error");
  process.exit(1);
});
