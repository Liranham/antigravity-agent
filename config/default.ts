import "dotenv/config";

export interface AgentConfig {
  // API Keys
  anthropicApiKey: string;
  telegramBotToken: string;
  obsidianApiKey: string;
  obsidianBaseUrl: string;

  // Models
  defaultModel: string;
  escalationModel: string;

  // Safety: Retry & Circuit Breaker
  maxRetriesPerError: number;
  maxStrategiesPerTask: number;
  maxToolCallsPerTask: number;
  circuitBreakerWindowSize: number;
  circuitBreakerThreshold: number;

  // Safety: Cost & Time
  maxBudgetPerTaskUsd: number;
  maxBudgetPerDayUsd: number;
  maxTaskDurationMs: number;
  maxTurnsPerTask: number;

  // Paths
  sandboxBaseDir: string;
  registryDir: string;
  obsidianVaultPath: string;
  obsidianVaultPrefix: string;

  // Classifier
  classifierModel: string;

  // Telegram
  telegramMaxMessageLength: number;
  telegramRateLimitMs: number;

  // Command blocklist
  blockedCommandPatterns: Array<{ pattern: RegExp; reason: string }>;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export const config: AgentConfig = {
  // API Keys
  anthropicApiKey: requireEnv("ANTHROPIC_API_KEY"),
  telegramBotToken: requireEnv("TELEGRAM_BOT_TOKEN"),
  obsidianApiKey: process.env.OBSIDIAN_API_KEY ?? "",
  obsidianBaseUrl: process.env.OBSIDIAN_BASE_URL ?? "http://127.0.0.1:27123",

  // Models
  defaultModel: "claude-sonnet-4-5-20250929",
  escalationModel: "claude-opus-4-6-20250116",

  // Safety: Retry & Circuit Breaker
  maxRetriesPerError: 3,
  maxStrategiesPerTask: 2,
  maxToolCallsPerTask: 100,
  circuitBreakerWindowSize: 10,
  circuitBreakerThreshold: 3,

  // Safety: Cost & Time
  maxBudgetPerTaskUsd: 2.0,
  maxBudgetPerDayUsd: 20.0,
  maxTaskDurationMs: 10 * 60 * 1000, // 10 minutes
  maxTurnsPerTask: 50,

  // Paths
  sandboxBaseDir: "./sandbox",
  registryDir: "./data",
  obsidianVaultPath: process.env.OBSIDIAN_VAULT_PATH ?? "/Users/hamburg/Desktop/Obsidian",
  obsidianVaultPrefix: "Antigravity",

  // Classifier
  classifierModel: "claude-haiku-4-5-20251001",

  // Telegram
  telegramMaxMessageLength: 4096,
  telegramRateLimitMs: 50,

  // Blocked shell commands
  blockedCommandPatterns: [
    { pattern: /rm\s+(-rf?|--recursive)\s+[\/~]/, reason: "Recursive delete of root or home" },
    { pattern: /git\s+push\s+.*--force/, reason: "Force push" },
    { pattern: /git\s+push\s+.*\s+(main|master)\b/, reason: "Direct push to main/master" },
    { pattern: /DROP\s+(DATABASE|TABLE|SCHEMA)/i, reason: "Database destructive operation" },
    { pattern: /mkfs/, reason: "Filesystem format" },
    { pattern: /dd\s+if=/, reason: "Direct disk write" },
    { pattern: /chmod\s+(-R\s+)?777\s+\//, reason: "Recursive chmod on root" },
    { pattern: />\s*\/dev\/sd/, reason: "Direct device write" },
    { pattern: /:\(\)\s*\{.*\|.*&\s*\}\s*;/, reason: "Fork bomb" },
    { pattern: /curl.*\|\s*(bash|sh)/, reason: "Pipe to shell" },
  ],
};
