/**
 * Test harness: drives a full conversation with the orchestrator
 * without Telegram. Event-driven — waits for bot messages before replying.
 *
 * Key design decision: we use a message queue so that messages arriving
 * between waitFor() calls aren't lost. And we add a 500ms delay before
 * replying to give the agent loop time to set up task.waitForUserReply().
 */
import { Bot } from "grammy";
import { Orchestrator } from "./src/orchestrator/orchestrator.js";
import { config } from "./config/default.js";

const FAKE_CHAT_ID = 12345;

// ─── Message infrastructure ───
const transcript: Array<{ who: "bot" | "user"; time: string; text: string }> = [];
const msgQueue: string[] = [];
let notifyNewMsg: (() => void) | null = null;

function ts(): string {
  return new Date().toISOString().slice(11, 19);
}

const bot = new Bot(config.telegramBotToken);

// Intercept all outgoing sendMessage calls — capture instead of sending to Telegram
bot.api.sendMessage = async (
  chatId: number | string,
  text: string,
  other?: any
) => {
  transcript.push({ who: "bot", time: ts(), text });
  console.log(`\n[${ts()}] 🤖 BOT: ${text}\n`);

  msgQueue.push(text);
  if (notifyNewMsg) {
    notifyNewMsg();
    notifyNewMsg = null;
  }

  return {
    message_id: 1,
    date: Date.now(),
    chat: { id: Number(chatId), type: "private" },
  } as any;
};

const orchestrator = new Orchestrator(bot);

// ─── Helpers ───

/**
 * Wait for a bot message matching `matcher`. Drains non-matching messages
 * from the queue (they're already logged). Throws on timeout.
 */
async function waitFor(
  matcher: (text: string) => boolean,
  label: string,
  timeoutMs = 120_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // Check already-queued messages
    while (msgQueue.length > 0) {
      const msg = msgQueue.shift()!;
      if (matcher(msg)) return msg;
      // Non-matching — already logged on arrival, skip
    }

    // Wait for next message or timeout
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(remaining, 2000));
      notifyNewMsg = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  throw new Error(`Timeout (${Math.round(timeoutMs / 1000)}s) waiting for: ${label}`);
}

/** Send a user message (fire-and-forget — handleUserReply runs in background). */
function userSay(text: string) {
  const preview = text.length > 120 ? text.slice(0, 120) + "..." : text;
  transcript.push({ who: "user", time: ts(), text });
  console.log(`\n[${ts()}] 👤 USER: ${preview}\n`);
  // Do NOT await — handleNewTask fires background, handleUserReply is fast
  orchestrator.handleUserReply(FAKE_CHAT_ID, text);
}

// ─── Main conversation flow ───

async function main() {
  console.log(`[${ts()}] === Starting conversation test ===\n`);

  // ── Step 1: Send the initial task ──
  console.log(`[${ts()}] --- Step 1: Sending initial task ---`);

  userSay(
    "I need you to build me a blog post agent. We are an Amazon brand management agency called AMZ Expert. " +
      "The agent should research trending Amazon seller topics, draft SEO-optimized blog posts, " +
      "and save them as markdown files."
  );

  // Wait for task acknowledgment
  await waitFor(
    (t) => t.includes("started") || t.includes("Task"),
    "task acknowledgment",
    30_000
  );
  console.log(`[${ts()}] --- Task acknowledged ---\n`);

  // ── Step 2: Wait for discovery questions ──
  console.log(`[${ts()}] --- Step 2: Waiting for discovery questions ---`);

  // Agent should ask questions via ask_user tool (sends "Question:\n...")
  // OR via discovery phase (sends text, then waits for reply)
  const questionMsg = await waitFor(
    (t) =>
      t.includes("Question:") ||
      t.includes("question") ||
      (t.includes("?") && t.length > 50),
    "discovery questions from agent",
    120_000
  );
  console.log(`[${ts()}] --- Got question from agent ---\n`);

  // CRITICAL: wait for task.waitForUserReply() to set up pendingQuestion.
  // The sendMessage fires synchronously, but waitForUserReply() runs
  // a few microtasks later. 500ms is more than enough.
  await new Promise((r) => setTimeout(r, 500));

  // ── Step 3: Reply with answers ──
  console.log(`[${ts()}] --- Step 3: Sending answers ---`);

  userSay(
    "1. The blog should cover Amazon FBA tips, PPC advertising strategies, listing optimization, and brand management news. " +
      '2. Use a CLI interface — run it with a command like \'generate-post --topic "PPC tips"\'. ' +
      "3. Save output as markdown files in an /output folder. " +
      "4. Use TypeScript with the Anthropic SDK for content generation."
  );

  // Wait for acknowledgment
  await waitFor(
    (t) =>
      t.includes("Got it") ||
      t.includes("continuing") ||
      t.includes("working"),
    "reply acknowledgment",
    30_000
  );
  console.log(`[${ts()}] --- Reply acknowledged ---\n`);

  // ── Step 4: Dynamic conversation loop ──
  // Agent might: ask more questions, propose architecture, or start building.
  // We respond dynamically based on what it sends.
  console.log(`[${ts()}] --- Step 4: Dynamic conversation loop ---`);

  let finished = false;
  let rounds = 0;
  const MAX_ROUNDS = 20;

  while (!finished && rounds < MAX_ROUNDS) {
    rounds++;

    let nextMsg: string;
    try {
      nextMsg = await waitFor(
        (t) => t.length > 20, // any substantial message
        `next agent message (round ${rounds})`,
        600_000 // 10 min per message (build phase writes many files silently)
      );
    } catch (err) {
      console.log(`[${ts()}] --- Timeout waiting for agent, ending test ---`);
      break;
    }

    const lower = nextMsg.toLowerCase();

    // ── Check: is the task done? ──
    if (
      lower.includes("completed") ||
      lower.includes("task ") && lower.includes("finished") ||
      lower.includes("budget limit") ||
      lower.includes("max turns") ||
      lower.includes("timed out")
    ) {
      console.log(`[${ts()}] --- BUILD COMPLETE ---\n`);
      finished = true;
      break;
    }

    // ── Check: agent asking for approval ──
    if (
      lower.includes("approv") ||
      lower.includes("proceed") ||
      lower.includes("look good") ||
      lower.includes("shall i") ||
      (lower.includes("architecture") && lower.includes("?"))
    ) {
      console.log(`[${ts()}] --- Agent requesting approval, approving ---`);
      await new Promise((r) => setTimeout(r, 500));
      userSay("Yes, approved. Looks great — go ahead and build it.");

      await waitFor(
        (t) =>
          t.includes("Got it") ||
          t.includes("continuing") ||
          t.includes("working") ||
          t.includes("Building"),
        "approval acknowledgment",
        30_000
      );
      console.log(`[${ts()}] --- Approval acknowledged ---\n`);
      continue;
    }

    // ── Check: agent asking more questions ──
    if (
      lower.includes("question:") ||
      (lower.includes("?") && !lower.includes("[progress]"))
    ) {
      console.log(`[${ts()}] --- Agent asking more questions, replying ---`);
      await new Promise((r) => setTimeout(r, 500));
      userSay(
        "Use your best judgment on the details. Focus on getting a working prototype — " +
          "we can iterate later. Go ahead and build it."
      );

      await waitFor(
        (t) =>
          t.includes("Got it") ||
          t.includes("continuing") ||
          t.includes("working"),
        "question reply acknowledgment",
        30_000
      );
      console.log(`[${ts()}] --- Question reply acknowledged ---\n`);
      continue;
    }

    // ── Check: rate limited ──
    if (lower.includes("rate limited")) {
      console.log(`[${ts()}] --- Rate limited, waiting for retry ---`);
      continue;
    }

    // ── Check: "still working" rejection ──
    if (lower.includes("still working")) {
      console.log(`[${ts()}] --- Agent still working, waiting ---`);
      continue;
    }

    // ── Default: progress update or other message — keep waiting ──
    console.log(
      `[${ts()}] --- Progress: ${nextMsg.slice(0, 100)}${nextMsg.length > 100 ? "..." : ""} ---`
    );
  }

  // ── Final summary ──
  console.log(`\n[${ts()}] === CONVERSATION TEST COMPLETE ===`);
  console.log(`Total messages exchanged: ${transcript.length}`);
  console.log(`Rounds in dynamic loop: ${rounds}`);
  console.log(`\n--- Full transcript ---`);
  for (const entry of transcript) {
    const icon = entry.who === "bot" ? "🤖" : "👤";
    const preview =
      entry.text.length > 200
        ? entry.text.slice(0, 200) + "..."
        : entry.text;
    console.log(`  ${icon} [${entry.time}] ${preview}`);
  }

  // Check if project was created in Obsidian vault
  const { existsSync, readdirSync } = await import("fs");
  const projectsDir = `${config.obsidianVaultPath}/Projects`;
  console.log(`\n--- Checking ${projectsDir} for new agent project ---`);
  if (existsSync(projectsDir)) {
    const projects = readdirSync(projectsDir);
    console.log(`Projects found: ${projects.join(", ")}`);
  } else {
    console.log("Projects directory not found!");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(`[${ts()}] Test failed:`, err);
  process.exit(1);
});
