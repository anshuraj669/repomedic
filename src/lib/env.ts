import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Token used to clone, push branches and open pull requests. Needs `repo` scope (or fine-grained contents+PR write). */
  GITHUB_TOKEN: z.string().optional(),
  /** Comma-separated GitHub owners runs are allowed for. Empty = any public repo. Protects a public demo from abuse. */
  ALLOWED_OWNERS: z.string().optional().default(""),
  /** Max USD of model spend per run before the orchestrator stops starting new work. */
  RUN_BUDGET_USD: z.coerce.number().positive().default(3),
  /** Where repos are cloned. */
  WORK_DIR: z.string().default("/tmp/repomedic"),
  /** Path to a Chromium executable for the accessibility auditor (optional; Playwright default otherwise). */
  CHROMIUM_PATH: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) cached = EnvSchema.parse(process.env);
  return cached;
}

export function allowedOwners(): string[] {
  return env()
    .ALLOWED_OWNERS.split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
