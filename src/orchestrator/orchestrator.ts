import { Bot } from "grammy";
import { Task } from "./task.js";
import { runAgent } from "../agent/agent-runner.js";
import { createSandbox } from "../agent/sandbox.js";
import { CostTracker } from "../safety/cost-tracker.js";
import { MessageQueue } from "../telegram/message-queue.js";
import { formatStatus, splitMessage } from "../telegram/formatter.js";
import { withTimeout, TimeoutError } from "../utils/timer.js";
import { config } from "../../config/default.js";
import { logger } from "../utils/logger.js";
import { classifyIntent, extractEntities } from "../classifier/intent-classifier.js";
import { resolveProject, addProject, removeProject, listProjects } from "../registry/project-registry.js";
import { isGitRepo, createTaskBranch } from "../registry/git-branch.js";

export class Orchestrator {
  private activeTask: Task | null = null;
  private taskHistory: Task[] = [];
  private costTracker = new CostTracker();
  private messageQueue: MessageQueue;
  private pendingProjectAdd: { chatId: number; name: string } | null = null;

  constructor(private bot: Bot) {
    this.messageQueue = new MessageQueue(bot);
  }

  async handleNewTask(chatId: number, prompt: string): Promise<void> {
    if (this.activeTask && !["completed", "cancelled"].includes(this.activeTask.state)) {
      await this.messageQueue.send(
        chatId,
        `A task is already running (${this.activeTask.id}: ${this.activeTask.state}). Say "stop" to abort it first.`
      );
      return;
    }

    const task = new Task(chatId, prompt);
    this.activeTask = task;
    task.currentModel = config.defaultModel;

    // Resolve project from prompt, or fall back to sandbox
    const project = resolveProject(prompt);

    if (project) {
      task.projectName = project.name;

      if (!isGitRepo(project.path)) {
        await this.messageQueue.send(
          chatId,
          `Project "${project.name}" at ${project.path} is not a git repo. Falling back to sandbox.`
        );
        task.sandboxDir = createSandbox(task.id);
        task.projectName = undefined;
      } else {
        const branchResult = createTaskBranch(project.path, task.id);

        if (!branchResult.success) {
          await this.messageQueue.send(
            chatId,
            `Could not create branch for "${project.name}": ${branchResult.error}\nFalling back to sandbox.`
          );
          task.sandboxDir = createSandbox(task.id);
          task.projectName = undefined;
        } else {
          task.sandboxDir = project.path;
          task.branchName = branchResult.branchName;
          task.addEvent("branch_created", {
            project: project.name,
            branch: branchResult.branchName,
            path: project.path,
          });
          await this.messageQueue.send(
            chatId,
            `Working on "${project.name}" — branch ${branchResult.branchName}`
          );
        }
      }
    } else {
      task.sandboxDir = createSandbox(task.id);
    }

    task.transition("executing");

    logger.info(
      { taskId: task.id, prompt: prompt.slice(0, 100), project: task.projectName ?? "sandbox" },
      "New task started"
    );
    await this.messageQueue.send(chatId, `Task ${task.id} started. Working on it...`);

    // Run the agent in the background — do NOT await.
    // Grammy processes updates sequentially, so if we await here,
    // no further Telegram messages (including user replies to ask_user)
    // can be processed until the task finishes. That causes a deadlock.
    this.runTaskInBackground(task, chatId);
  }

  private runTaskInBackground(task: Task, chatId: number): void {
    withTimeout(
      runAgent(task, {
        onText: async (text) => {
          await this.messageQueue.send(chatId, text);
        },
        onToolCall: async (name, input) => {
          logger.info({ taskId: task.id, tool: name }, "Tool call");
        },
        askUser: async (question) => {
          task.transition("clarifying");
          await this.messageQueue.send(chatId, `Question:\n${question}`);
          const answer = await task.waitForUserReply();
          task.transition("executing");
          return answer;
        },
        sendProgress: async (update) => {
          await this.messageQueue.send(chatId, `[Progress] ${update}`);
        },
      }),
      config.maxTaskDurationMs,
      () => {
        task.abortController.abort();
      }
    )
      .then(async () => {
        task.transition("completed");
        this.costTracker.recordCost(task.id, task.totalCostUsd);

        const locationInfo = task.branchName
          ? `Branch: ${task.branchName} in ${task.sandboxDir}`
          : `Files in: ${task.sandboxDir}`;

        await this.messageQueue.send(
          chatId,
          `Task ${task.id} completed.\nCost: $${task.totalCostUsd.toFixed(4)} | Turns: ${
            task.events.filter((e) => e.type === "tool_call").length
          }\n${locationInfo}`
        );
      })
      .catch(async (err) => {
        if (err instanceof TimeoutError) {
          task.transition("cancelled");
          await this.messageQueue.send(chatId, `Task ${task.id} timed out after ${config.maxTaskDurationMs / 1000}s.`);
        } else {
          task.transition("cancelled");
          logger.error({ err, taskId: task.id }, "Task failed");
          await this.messageQueue.send(chatId, `Task ${task.id} failed: ${(err as Error).message}`);
        }
      })
      .finally(() => {
        this.taskHistory.push(task);
        this.activeTask = null;
      });
  }

  async handleUserReply(chatId: number, text: string): Promise<void> {
    try {
      // Priority 1: pending question from active task
      if (this.activeTask && this.activeTask.chatId === chatId && this.activeTask.hasPendingQuestion) {
        this.activeTask.receiveUserReply(text);
        await this.messageQueue.send(chatId, "Got it, working on it...");
        return;
      }

      // Priority 1b: task is running but not waiting for reply — tell the user
      if (this.activeTask && this.activeTask.chatId === chatId && !["completed", "cancelled"].includes(this.activeTask.state)) {
        await this.messageQueue.send(
          chatId,
          `I'm still working on task ${this.activeTask.id}. Say "stop" to abort it first.`
        );
        return;
      }

      // Priority 2: pending project add (waiting for path)
      if (this.pendingProjectAdd && this.pendingProjectAdd.chatId === chatId) {
        const { name } = this.pendingProjectAdd;
        this.pendingProjectAdd = null;
        const path = text.trim();
        try {
          const entry = addProject(name, path);
          await this.messageQueue.send(
            chatId,
            `Project registered:\n  Name: ${entry.name}\n  Path: ${entry.path}`
          );
        } catch (err) {
          await this.messageQueue.send(chatId, `Failed to register project: ${(err as Error).message}`);
        }
        return;
      }

      // Priority 3: classify intent via Haiku (with timeout)
      let intent: Awaited<ReturnType<typeof classifyIntent>>;
      try {
        intent = await Promise.race([
          classifyIntent(text),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Classification timeout")), 10_000)
          ),
        ]);
      } catch {
        // If classification fails or times out, treat as new task
        logger.warn("Intent classification failed or timed out, defaulting to new_task");
        intent = "new_task";
      }

      switch (intent) {
        case "new_task":
          await this.handleNewTask(chatId, text);
          break;

        case "check_status":
          await this.handleStatus(chatId);
          break;

        case "stop_task":
          await this.handleStop(chatId);
          break;

        case "show_history":
          await this.handleHistory(chatId);
          break;

        case "greeting":
          await this.messageQueue.send(
            chatId,
            "Hey! Send me a coding task or ask what I can do."
          );
          break;

        case "help":
          await this.messageQueue.send(
            chatId,
            "I'm Antigravity, a coding agent. Here's what I can do:\n\n" +
              "- Send me any coding task in plain English\n" +
              "- Ask about the status of a running task\n" +
              "- Tell me to stop a task\n" +
              "- Ask to see recent task history\n\n" +
              "Slash commands also work: /newtask, /status, /stop, /history"
          );
          break;

        case "add_project":
          await this.handleAddProject(chatId, text);
          break;

        case "remove_project":
          await this.handleRemoveProject(chatId, text);
          break;

        case "list_projects":
          await this.handleListProjects(chatId);
          break;

        default:
          await this.handleNewTask(chatId, text);
      }
    } catch (err) {
      logger.error({ err, chatId }, "handleUserReply crashed");
      try {
        await this.messageQueue.send(chatId, "Something went wrong. Please try again.");
      } catch {
        // Last resort — can't even send error message
        logger.error("Failed to send error message to user");
      }
    }
  }

  async handleStop(chatId: number): Promise<void> {
    if (!this.activeTask || this.activeTask.chatId !== chatId) {
      await this.messageQueue.send(chatId, "No active task to stop.");
      return;
    }

    this.activeTask.abortController.abort();
    this.activeTask.cancelPendingQuestion();
    this.activeTask.transition("cancelled");
    await this.messageQueue.send(chatId, `Task ${this.activeTask.id} stopped.`);
    this.taskHistory.push(this.activeTask);
    this.activeTask = null;
  }

  async handleStatus(chatId: number): Promise<void> {
    if (!this.activeTask) {
      await this.messageQueue.send(chatId, "No active task.");
      return;
    }

    await this.messageQueue.send(chatId, formatStatus(this.activeTask));
  }

  async handleHistory(chatId: number): Promise<void> {
    if (this.taskHistory.length === 0) {
      await this.messageQueue.send(chatId, "No task history yet.");
      return;
    }

    const recent = this.taskHistory.slice(-5).reverse();
    const lines = recent.map(
      (t) =>
        `${t.id} | ${t.state} | $${t.totalCostUsd.toFixed(4)} | "${t.prompt.slice(0, 60)}"`
    );
    await this.messageQueue.send(chatId, `Recent tasks:\n\n${lines.join("\n")}`);
  }

  async handleAddProject(chatId: number, text: string): Promise<void> {
    const entities = await extractEntities(text);

    if (!entities.projectName) {
      await this.messageQueue.send(
        chatId,
        "I couldn't figure out the project name. Can you try again? For example:\n\"I have a project called my-app at /path/to/my-app\""
      );
      return;
    }

    if (!entities.path) {
      // Ask for the path — store as a pending add so we can complete it on reply
      this.pendingProjectAdd = { chatId, name: entities.projectName };
      await this.messageQueue.send(
        chatId,
        `Got it — "${entities.projectName}". What's the path to the project directory?`
      );
      return;
    }

    try {
      const entry = addProject(entities.projectName, entities.path);
      await this.messageQueue.send(
        chatId,
        `Project registered:\n  Name: ${entry.name}\n  Path: ${entry.path}`
      );
    } catch (err) {
      await this.messageQueue.send(chatId, `Failed to register project: ${(err as Error).message}`);
    }
  }

  async handleRemoveProject(chatId: number, text: string): Promise<void> {
    const entities = await extractEntities(text);

    if (!entities.projectName) {
      await this.messageQueue.send(chatId, "Which project should I remove? Just tell me the name.");
      return;
    }

    const removed = removeProject(entities.projectName);
    if (removed) {
      await this.messageQueue.send(
        chatId,
        `Project "${entities.projectName}" unlinked from my registry. The original project files are untouched.`
      );
    } else {
      await this.messageQueue.send(chatId, `No project named "${entities.projectName}" found in my registry.`);
    }
  }

  async handleListProjects(chatId: number): Promise<void> {
    const projects = listProjects();
    if (projects.length === 0) {
      await this.messageQueue.send(
        chatId,
        "No projects registered yet.\n\nSay something like: add project my-app at /path/to/my-app"
      );
      return;
    }

    const lines = projects.map((p) => `  ${p.name} -> ${p.path}`);
    await this.messageQueue.send(chatId, `Registered projects:\n\n${lines.join("\n")}`);
  }
}
