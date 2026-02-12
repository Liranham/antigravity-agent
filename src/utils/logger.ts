import pino from "pino";
import { resolve } from "path";

const logFile = resolve("./agent.log");

export const logger = pino(
  {
    level: process.env.LOG_LEVEL ?? "info",
  },
  pino.destination({ dest: logFile, sync: true })
);

export function taskLogger(taskId: string) {
  return logger.child({ taskId });
}
