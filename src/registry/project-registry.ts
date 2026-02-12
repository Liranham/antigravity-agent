import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { z } from "zod";
import { config } from "../../config/default.js";
import { logger } from "../utils/logger.js";

const ProjectEntrySchema = z.object({
  name: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
  path: z.string().min(1),
  addedAt: z.string().datetime(),
});

const RegistrySchema = z.object({
  projects: z.array(ProjectEntrySchema),
});

export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;

const REGISTRY_PATH = resolve(config.registryDir, "project-registry.json");

function loadRegistry(): ProjectEntry[] {
  if (!existsSync(REGISTRY_PATH)) return [];
  const raw = readFileSync(REGISTRY_PATH, "utf-8");
  const parsed = RegistrySchema.parse(JSON.parse(raw));
  return parsed.projects;
}

function saveRegistry(projects: ProjectEntry[]): void {
  const dir = dirname(REGISTRY_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(REGISTRY_PATH, JSON.stringify({ projects }, null, 2), "utf-8");
}

export function addProject(name: string, path: string): ProjectEntry {
  const normalized = name.toLowerCase().replace(/\s+/g, "-");
  ProjectEntrySchema.shape.name.parse(normalized);

  const resolvedPath = resolve(path);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Path does not exist: ${resolvedPath}`);
  }

  const projects = loadRegistry();
  const existing = projects.find((p) => p.name === normalized);
  if (existing) {
    throw new Error(`Project "${normalized}" already registered at ${existing.path}`);
  }

  const entry: ProjectEntry = {
    name: normalized,
    path: resolvedPath,
    addedAt: new Date().toISOString(),
  };

  projects.push(entry);
  saveRegistry(projects);
  logger.info({ name: normalized, path: resolvedPath }, "Project registered");
  return entry;
}

export function removeProject(name: string): boolean {
  const projects = loadRegistry();
  const idx = projects.findIndex((p) => p.name === name.toLowerCase());
  if (idx === -1) return false;
  projects.splice(idx, 1);
  saveRegistry(projects);
  logger.info({ name }, "Project removed");
  return true;
}

export function listProjects(): ProjectEntry[] {
  return loadRegistry();
}

export function resolveProject(prompt: string): ProjectEntry | null {
  const projects = loadRegistry();
  if (projects.length === 0) return null;

  // Sort by name length descending to match longest first
  const sorted = [...projects].sort((a, b) => b.name.length - a.name.length);
  const promptLower = prompt.toLowerCase();

  for (const project of sorted) {
    const regex = new RegExp(`\\b${escapeRegex(project.name)}\\b`, "i");
    if (regex.test(promptLower)) {
      logger.info({ project: project.name, path: project.path }, "Project detected in prompt");
      return project;
    }
  }

  return null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
