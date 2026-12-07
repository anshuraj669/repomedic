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
  /** Max total model spend (USD) across runs started in the last 24 hours. 0 = no limit. Protects a public demo. */
  DAILY_BUDGET_USD: z.coerce.number().min(0).default(0),
  /** Lets the owner bypass the public-demo limits by sending it as the x-repomedic-admin header (or ?admin= in the UI). */
  ADMIN_TOKEN: z.string().optional(),
  /** Pin a run on the home page. Defaults to the most complete recent successful run. */
  FEATURED_RUN_ID: z.string().uuid().optional().or(z.literal("")),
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

/**
 * Whether visitors may open pull requests. Read straight from process.env (not env()) so the page can
 * check it without a database URL. Set PUBLIC_PRS=false on a public demo.
 */
export function publicPrsAllowed(): boolean {
  return (process.env.PUBLIC_PRS ?? "true").toLowerCase() !== "false";
}

/** Constant-time check of the admin token. */
export function isAdmin(token: string | null | undefined): boolean {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected || !token || token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
