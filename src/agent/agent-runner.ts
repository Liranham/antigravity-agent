import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../config/default.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { checkCommand } from "../safety/command-blocklist.js";
import { taskLogger } from "../utils/logger.js";
import type { Task } from "../orchestrator/task.js";

const client = new Anthropic({ apiKey: config.anthropicApiKey });

export interface AgentCallbacks {
  onText: (text: string) => Promise<void>;
  onToolCall: (name: string, input: Record<string, unknown>) => Promise<void>;
  askUser: (question: string) => Promise<string>;
  sendProgress: (update: string) => Promise<void>;
}

interface ToolResult {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

/**
 * Runs the agent loop: sends messages to Claude, executes tool calls,
 * feeds results back, until the model stops or safety rails trigger.
 */
export async function runAgent(task: Task, callbacks: AgentCallbacks): Promise<void> {
  const log = taskLogger(task.id);
  const model = task.currentModel ?? config.defaultModel;
  const sandboxDir = task.sandboxDir!;
  const systemPrompt = buildSystemPrompt(
    task.projectName && task.branchName
      ? { projectMode: { name: task.projectName, branchName: task.branchName, path: sandboxDir } }
      : undefined
  );

  // Define the tools the agent can use
  const tools: Anthropic.Tool[] = [
    {
      name: "bash",
      description:
        "Run a shell command in the task sandbox. Use for installing deps, running code, tests, etc.",
      input_schema: {
        type: "object" as const,
        properties: {
          command: {
            type: "string",
            description: "The shell command to execute",
          },
        },
        required: ["command"],
      },
    },
    {
      name: "write_file",
      description: "Create or overwrite a file in the sandbox.",
      input_schema: {
        type: "object" as const,
        properties: {
          path: {
            type: "string",
            description: "File path relative to sandbox root",
          },
          content: {
            type: "string",
            description: "File content",
          },
        },
        required: ["path", "content"],
      },
    },
    {
      name: "read_file",
      description: "Read a file from the sandbox.",
      input_schema: {
        type: "object" as const,
        properties: {
          path: {
            type: "string",
            description: "File path relative to sandbox root",
          },
        },
        required: ["path"],
      },
    },
    {
      name: "list_files",
      description: "List files in a directory within the sandbox.",
      input_schema: {
        type: "object" as const,
        properties: {
          path: {
            type: "string",
            description: "Directory path relative to sandbox root (default: '.')",
          },
        },
        required: [],
      },
    },
    {
      name: "ask_user",
      description:
        "Ask the human a question via Telegram. Use for clarifying requirements, getting approval, or when you are stuck.",
      input_schema: {
        type: "object" as const,
        properties: {
          question: {
            type: "string",
            description: "The question to ask",
          },
        },
        required: ["question"],
      },
    },
    {
      name: "send_progress",
      description:
        "Send a progress update to the human via Telegram. Use to keep them informed.",
      input_schema: {
        type: "object" as const,
        properties: {
          message: {
            type: "string",
            description: "The progress update",
          },
        },
        required: ["message"],
      },
    },
    {
      name: "create_agent_project",
      description:
        "Create a new agent project directory in the Obsidian vault's Projects folder. Use this when building a new agent so the project lives in the vault alongside other agents. After calling this, use write_file with paths like 'project-name/src/index.ts' to write files into it.",
      input_schema: {
        type: "object" as const,
        properties: {
          name: {
            type: "string",
            description:
              "The project directory name (kebab-case, e.g. 'slack-draft-agent')",
          },
        },
        required: ["name"],
      },
    },
  ];

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: task.prompt },
  ];

  let turns = 0;
  let hasEverCalledTools = false;

  while (turns < config.maxTurnsPerTask) {
    if (task.abortController.signal.aborted) {
      log.info("Task aborted");
      break;
    }

    turns++;
    log.info({ turn: turns, model }, "Agent turn");

    // Call Claude with retry on rate limits
    let response: Anthropic.Message;
    let retries = 0;
    const maxRetries = 4;
    while (true) {
      try {
        response = await client.messages.create({
          model,
          max_tokens: 4096,
          system: systemPrompt,
          tools,
          messages,
        });
        break;
      } catch (err: any) {
        const status = err?.status ?? err?.error?.status;
        if (status === 429 && retries < maxRetries) {
          retries++;
          const backoff = Math.min(2 ** retries * 5_000, 60_000); // 10s, 20s, 40s, 60s
          log.warn({ retries, backoffMs: backoff }, "Rate limited, backing off");
          await callbacks.sendProgress(`Rate limited — waiting ${Math.round(backoff / 1000)}s before retry...`);
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        log.error({ err }, "API call failed");
        throw err;
      }
    }

    // Track cost (rough estimate based on token counts)
    const inputTokens = response.usage.input_tokens;
    const outputTokens = response.usage.output_tokens;
    task.totalTokensIn += inputTokens;
    task.totalTokensOut += outputTokens;
    // Rough cost estimate: $3/MTok input, $15/MTok output for sonnet
    const costEstimate = (inputTokens * 3 + outputTokens * 15) / 1_000_000;
    task.totalCostUsd += costEstimate;

    // Process response blocks
    const toolResults: ToolResult[] = [];

    for (const block of response.content) {
      if (block.type === "text" && block.text) {
        await callbacks.onText(block.text);
      }

      if (block.type === "tool_use") {
        hasEverCalledTools = true;
        const toolName = block.name;
        const toolInput = block.input as Record<string, unknown>;

        log.info({ tool: toolName }, "Tool call");
        await callbacks.onToolCall(toolName, toolInput);

        // Check circuit breaker before executing
        const cbState = task.circuitBreaker.state;
        if (cbState === "open") {
          const reason = task.circuitBreaker.getTripReason();
          log.warn({ reason }, "Circuit breaker tripped");
          toolResults.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: `CIRCUIT BREAKER: ${reason}. You MUST stop and use the ask_user tool to get human guidance.`,
            is_error: true,
          });
          continue;
        }

        // Execute the tool
        const result = await executeTool(toolName, toolInput, sandboxDir, callbacks, task, log);

        // Track errors in circuit breaker
        if (result.is_error) {
          task.circuitBreaker.recordEvent(toolName, true, result.content);
          const decision = task.retryTracker.recordError(result.content);

          if (decision.action === "change_strategy") {
            result.content += "\n\nSAFETY: You have retried this same error 3 times. Try a COMPLETELY DIFFERENT approach.";
          } else if (decision.action === "escalate_model") {
            result.content += "\n\nSAFETY: Multiple strategies have failed. Ask the human for guidance using ask_user.";
          } else if (decision.action === "ask_human") {
            result.content += "\n\nSAFETY: You are stuck. You MUST use the ask_user tool now.";
          }
        } else {
          task.circuitBreaker.recordEvent(toolName, false);
        }

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: result.content,
          is_error: result.is_error,
        });
      }
    }

    // If the model stopped without tool use
    if (response.stop_reason === "end_turn") {
      const hasToolUseThisTurn = response.content.some(
        (b) => b.type === "tool_use"
      );

      if (!hasToolUseThisTurn) {
        // Check if the agent's text ends with a question — if so, it's
        // waiting for the user to reply (discovery phase, approval request, etc.).
        const textBlocks = response.content.filter(
          (b): b is Anthropic.TextBlock => b.type === "text"
        );
        const lastText =
          textBlocks.length > 0
            ? textBlocks[textBlocks.length - 1].text.trim()
            : "";
        const looksLikeQuestion = lastText.endsWith("?");

        if (!hasEverCalledTools || looksLikeQuestion) {
          log.info(
            { looksLikeQuestion, hasEverCalledTools },
            "Agent sent text without tools this turn, waiting for user reply"
          );
          task.transition("clarifying");
          const userReply = await task.waitForUserReply();
          task.transition("executing");
          await callbacks.sendProgress("Got it, continuing...");
          messages.push({ role: "assistant", content: response.content });
          messages.push({ role: "user", content: userReply });
          continue;
        }
      }

      log.info("Agent finished (end_turn)");
      break;
    }

    // Feed tool results back
    if (toolResults.length > 0) {
      messages.push({ role: "assistant", content: response.content });
      messages.push({
        role: "user",
        content: toolResults.map((r) => ({
          type: r.type,
          tool_use_id: r.tool_use_id,
          content: r.content,
          is_error: r.is_error,
        })),
      });
    }

    // Check cost budget
    const budget = task.totalCostUsd;
    if (budget >= config.maxBudgetPerTaskUsd) {
      log.warn({ budget }, "Task budget exceeded");
      await callbacks.onText(`Budget limit reached ($${budget.toFixed(4)}). Stopping.`);
      break;
    }
  }

  if (turns >= config.maxTurnsPerTask) {
    log.warn({ turns }, "Max turns reached");
    await callbacks.onText(`Reached maximum turns (${config.maxTurnsPerTask}). Stopping.`);
  }
}

import { resolve as resolveAbsolute } from "path";

/** Check if a resolved path is inside any of the allowed directories. */
function isAllowedPath(filePath: string, allowedDirs: string[]): boolean {
  const resolved = resolveAbsolute(filePath);
  return allowedDirs.some((dir) => resolved.startsWith(resolveAbsolute(dir)));
}

async function executeTool(
  name: string,
  input: Record<string, unknown>,
  sandboxDir: string,
  callbacks: AgentCallbacks,
  task: Task,
  log: ReturnType<typeof taskLogger>
): Promise<{ content: string; is_error?: boolean }> {
  // Build the list of directories the agent is allowed to read/write
  const allowedDirs = [sandboxDir];
  if (task.vaultProjectDir) {
    allowedDirs.push(task.vaultProjectDir);
  }

  try {
    switch (name) {
      case "bash": {
        const command = input.command as string;

        // Safety check
        const blockResult = checkCommand(command);
        if (blockResult.blocked) {
          return { content: `BLOCKED: ${blockResult.reason}`, is_error: true };
        }

        const { execSync } = await import("child_process");
        // Run bash in the vault project dir if one is set, otherwise sandbox
        const cwd = task.vaultProjectDir ?? sandboxDir;
        try {
          const output = execSync(command, {
            cwd,
            timeout: 30_000,
            maxBuffer: 1024 * 1024,
            encoding: "utf-8",
            env: { ...process.env, HOME: process.env.HOME },
          });
          return { content: output || "(no output)" };
        } catch (err: any) {
          const stderr = err.stderr?.toString() ?? "";
          const stdout = err.stdout?.toString() ?? "";
          return {
            content: `Command failed (exit ${err.status}):\n${stderr || stdout || err.message}`,
            is_error: true,
          };
        }
      }

      case "write_file": {
        const { resolve: resolvePath } = await import("path");
        const { writeFileSync, mkdirSync } = await import("fs");
        // Resolve relative to vault project dir if set, otherwise sandbox
        const baseDir = task.vaultProjectDir ?? sandboxDir;
        const filePath = resolvePath(baseDir, input.path as string);

        if (!isAllowedPath(filePath, allowedDirs)) {
          return { content: "BLOCKED: Path escapes allowed directories", is_error: true };
        }

        mkdirSync(resolvePath(filePath, ".."), { recursive: true });
        writeFileSync(filePath, input.content as string, "utf-8");
        return { content: `Written: ${input.path}` };
      }

      case "read_file": {
        const { resolve: resolvePath } = await import("path");
        const { readFileSync } = await import("fs");
        const baseDir = task.vaultProjectDir ?? sandboxDir;
        const filePath = resolvePath(baseDir, input.path as string);

        if (!isAllowedPath(filePath, allowedDirs)) {
          return { content: "BLOCKED: Path escapes allowed directories", is_error: true };
        }

        const content = readFileSync(filePath, "utf-8");
        return { content };
      }

      case "list_files": {
        const { resolve: resolvePath } = await import("path");
        const { readdirSync } = await import("fs");
        const baseDir = task.vaultProjectDir ?? sandboxDir;
        const dirPath = resolvePath(baseDir, (input.path as string) ?? ".");

        if (!isAllowedPath(dirPath, allowedDirs)) {
          return { content: "BLOCKED: Path escapes allowed directories", is_error: true };
        }

        const files = readdirSync(dirPath, { recursive: true, encoding: "utf-8" });
        return { content: files.join("\n") || "(empty directory)" };
      }

      case "create_agent_project": {
        const { resolve: resolvePath, join: joinPath } = await import("path");
        const { mkdirSync, existsSync } = await import("fs");

        const projectName = (input.name as string).trim();
        if (!projectName || /[\/\\]/.test(projectName)) {
          return { content: "Invalid project name. Use kebab-case with no slashes.", is_error: true };
        }

        const projectsDir = joinPath(config.obsidianVaultPath, "Projects");
        const projectDir = resolvePath(projectsDir, projectName);

        if (existsSync(projectDir)) {
          // Directory already exists — allow the agent to work in it
          task.vaultProjectDir = projectDir;
          log.info({ projectDir }, "Agent project already exists, using it");
          return {
            content: `Project directory already exists at: ${projectDir}\nYou can now write files into it using write_file with paths relative to the project root.`,
          };
        }

        mkdirSync(projectDir, { recursive: true });
        task.vaultProjectDir = projectDir;
        log.info({ projectDir }, "Agent project created in vault");

        return {
          content: `Created project directory: ${projectDir}\nAll file tools (write_file, read_file, list_files) and bash now operate relative to this directory.`,
        };
      }

      case "ask_user": {
        const question = input.question as string;
        log.info({ question }, "Agent asking user");
        const answer = await callbacks.askUser(question);
        return { content: answer };
      }

      case "send_progress": {
        const message = input.message as string;
        await callbacks.sendProgress(message);
        return { content: "Progress update sent." };
      }

      default:
        return { content: `Unknown tool: ${name}`, is_error: true };
    }
  } catch (err: any) {
    return { content: `Tool error: ${err.message}`, is_error: true };
  }
}
