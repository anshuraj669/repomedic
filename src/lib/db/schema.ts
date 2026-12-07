import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  bigserial,
  doublePrecision,
  index,
  boolean,
} from "drizzle-orm/pg-core";
import type { RunOptions, Baseline, TaskPlan, Evidence } from "@/lib/types";

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repoUrl: text("repo_url").notNull(),
    owner: text("owner").notNull(),
    repo: text("repo").notNull(),
    branch: text("branch"),
    baseSha: text("base_sha"),
    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed", "cancelled"],
    })
      .notNull()
      .default("queued"),
    phase: text("phase").notNull().default("queued"),
    options: jsonb("options").$type<RunOptions>().notNull(),
    baseline: jsonb("baseline").$type<Baseline>(),
    error: text("error"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    lockedBy: text("locked_by"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Set when the run was started by a schedule rather than by a person. */
    scheduleId: uuid("schedule_id"),
  },
  (t) => [index("runs_status_idx").on(t.status, t.createdAt)],
);

/** Recurring maintenance: the worker turns each due schedule into a queued run. */
export const schedules = pgTable(
  "schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repoUrl: text("repo_url").notNull(),
    owner: text("owner").notNull(),
    repo: text("repo").notNull(),
    branch: text("branch"),
    options: jsonb("options").$type<RunOptions>().notNull(),
    intervalHours: integer("interval_hours").notNull().default(168),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull().defaultNow(),
    enabled: boolean("enabled").notNull().default(true),
    lastRunId: uuid("last_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("schedules_due_idx").on(t.enabled, t.nextRunAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    kind: text("kind", { enum: ["deps", "a11y", "docs"] }).notNull(),
    title: text("title").notNull(),
    risk: text("risk", { enum: ["low", "medium", "high"] }).notNull().default("medium"),
    status: text("status", {
      enum: ["planned", "patching", "verifying", "passed", "failed", "skipped"],
    })
      .notNull()
      .default("planned"),
    plan: jsonb("plan").$type<TaskPlan>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    diff: text("diff"),
    evidence: jsonb("evidence").$type<Evidence>(),
    prUrl: text("pr_url"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("tasks_run_idx").on(t.runId, t.position)],
);

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    taskId: uuid("task_id"),
    level: text("level", { enum: ["info", "warn", "error", "success"] })
      .notNull()
      .default("info"),
    agent: text("agent").notNull(),
    message: text("message").notNull(),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_run_idx").on(t.runId, t.id)],
);

export type Run = typeof runs.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type RunEvent = typeof events.$inferSelect;
export type Schedule = typeof schedules.$inferSelect;
