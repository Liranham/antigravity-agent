import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../config/default.js";
import { logger } from "../utils/logger.js";

const client = new Anthropic({ apiKey: config.anthropicApiKey });

export type UserIntent =
  | "new_task"
  | "check_status"
  | "stop_task"
  | "show_history"
  | "greeting"
  | "help"
  | "add_project"
  | "remove_project"
  | "list_projects";

const VALID_INTENTS: Set<string> = new Set([
  "new_task",
  "check_status",
  "stop_task",
  "show_history",
  "greeting",
  "help",
  "add_project",
  "remove_project",
  "list_projects",
]);

const CLASSIFICATION_PROMPT = `You are an intent classifier for a coding agent bot. Classify the user's message into exactly one intent.

Intents:
- new_task: The user wants to start a new coding task, build something, fix a bug, or asks a technical question that requires work.
- check_status: The user is asking about the status or progress of a current task. Examples: "how's it going", "any updates", "what's the status".
- stop_task: The user wants to stop, cancel, or abort the current task. Examples: "stop", "cancel that", "abort", "nevermind".
- show_history: The user wants to see past tasks or recent history. Examples: "what have you done", "show history", "recent tasks".
- greeting: A casual greeting with no task intent. Examples: "hi", "hello", "hey there", "good morning".
- help: The user is asking what the bot can do or how to use it. Examples: "help", "what can you do", "how does this work".
- add_project: The user wants to register or add a project directory. Examples: "register my-app at /path/to/app", "add project foo", "link project bar to /path".
- remove_project: The user wants to unregister or remove a project. Examples: "remove project my-app", "unlink my-app", "delete project foo".
- list_projects: The user wants to see registered projects. Examples: "show projects", "what projects do I have", "list my projects".

Respond with ONLY the intent name, nothing else.`;

export interface ExtractedEntities {
  projectName?: string;
  path?: string;
}

const EXTRACTION_PROMPT = `Extract structured data from the user's message about a project. Return a JSON object with these fields:
- "projectName": The name of the project (string, or null if not mentioned). Preserve the original casing and spacing.
- "path": The filesystem path to the project (string, or null if not mentioned).

Examples:
- "I have a project called Slack Draft Agent, add it" → {"projectName": "Slack Draft Agent", "path": null}
- "register my-app at /Users/me/projects/my-app" → {"projectName": "my-app", "path": "/Users/me/projects/my-app"}
- "remove the weather-api project" → {"projectName": "weather-api", "path": null}
- "add project todo-app, it's in /home/user/todo-app" → {"projectName": "todo-app", "path": "/home/user/todo-app"}

Respond with ONLY valid JSON, nothing else.`;

export async function extractEntities(userMessage: string): Promise<ExtractedEntities> {
  try {
    const response = await client.messages.create({
      model: config.classifierModel,
      max_tokens: 200,
      system: EXTRACTION_PROMPT,
      messages: [{ role: "user", content: userMessage }],
    });

    const raw =
      response.content[0]?.type === "text" ? response.content[0].text.trim() : "{}";

    const parsed = JSON.parse(raw);
    return {
      projectName: parsed.projectName ?? undefined,
      path: parsed.path ?? undefined,
    };
  } catch (err) {
    logger.error({ err }, "Entity extraction failed");
    return {};
  }
}

export async function classifyIntent(userMessage: string): Promise<UserIntent> {
  try {
    const response = await client.messages.create({
      model: config.classifierModel,
      max_tokens: 20,
      system: CLASSIFICATION_PROMPT,
      messages: [{ role: "user", content: userMessage }],
    });

    const raw =
      response.content[0]?.type === "text"
        ? response.content[0].text.trim().toLowerCase()
        : "";

    if (VALID_INTENTS.has(raw)) {
      logger.debug({ message: userMessage.slice(0, 50), intent: raw }, "Intent classified");
      return raw as UserIntent;
    }

    logger.warn({ raw, message: userMessage.slice(0, 50) }, "Unexpected classifier output, defaulting to new_task");
    return "new_task";
  } catch (err) {
    logger.error({ err }, "Intent classification failed, defaulting to new_task");
    return "new_task";
  }
}
