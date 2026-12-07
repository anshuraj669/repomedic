// End-to-end tests of the orchestrator's guarantees, against a real Postgres and real git/node processes.
// Run with TEST_DATABASE_URL set (CI provides one); skipped otherwise.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) {
  process.env.DATABASE_URL = TEST_DB;
  process.env.REPOMEDIC_LOG_STDOUT = "0";
  process.env.GITHUB_TOKEN = "";
}

import { asc, eq, sql as dsql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, schema, sql } from "@/lib/db";
import { executeRun, MAX_ATTEMPTS } from "@/agents/orchestrator";
import { claimNextRun, enqueueDueSchedules, reapStaleRuns } from "@/worker/queue";
import type { RunOptions } from "@/lib/types";
import {
  createFixture,
  FAKELIB_V2,
  fixReadme,
  migrateToHello,
  testDeps,
  type Fixture,
} from "./harness";

const ALL_OFF: RunOptions = { agents: { deps: false, a11y: false, docs: false }, maxUpgrades: 1, openPullRequests: true };
const opts = (o: Partial<RunOptions["agents"]>, extra: Partial<RunOptions> = {}): RunOptions => ({
  ...ALL_OFF,
  ...extra,
  agents: { ...ALL_OFF.agents, ...o },
});

async function newRun(options: RunOptions, status: "queued" | "running" = "running") {
  const [run] = await db
    .insert(schema.runs)
    .values({ repoUrl: "https://github.com/acme/app", owner: "acme", repo: "app", options, status })
    .returning({ id: schema.runs.id });
  return run.id;
}

async function load(runId: string) {
  const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, runId));
  const tasks = await db.select().from(schema.tasks).where(eq(schema.tasks.runId, runId)).orderBy(asc(schema.tasks.position));
  const events = await db.select().from(schema.events).where(eq(schema.events.runId, runId)).orderBy(asc(schema.events.id));
  return { run, tasks, events, log: events.map((e) => `${e.agent}: ${e.message}`).join("\n") };
}

describe.skipIf(!TEST_DB)("orchestrator (integration)", () => {
  let fx: Fixture;
  let workDir: string;

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: path.resolve(__dirname, "../../drizzle") });
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), "repomedic-work-"));
    process.env.WORK_DIR = workDir;
  });
  afterAll(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
    await sql.end({ timeout: 5 });
  });
  beforeEach(async () => {
    await db.execute(dsql`TRUNCATE runs, schedules CASCADE`);
    fx = await createFixture();
  });
  afterEach(() => fx.cleanup());

  it("verifies a docs fix, pushes the branch and opens a PR with evidence", async () => {
    const runId = await newRun(opts({ docs: true }));
    const deps = testDeps(fx, { agent: fixReadme });
    await executeRun(runId, deps);
    const { run, tasks, log } = await load(runId);

    expect(run.status).toBe("succeeded");
    expect(run.baseline?.docs?.findings.map((f) => f.claim)).toContain("`npm run serve`");
    expect(tasks).toHaveLength(1);
    const [t] = tasks;
    expect(t.status).toBe("passed");
    expect(t.evidence?.verdict).toBe("verified");
    expect(t.evidence?.crossChecks.find((c) => c.name === "docs")?.status).toBe("improved");
    expect(t.diff).toContain("+Run `npm start` to start the app.");

    // The branch really exists on the remote with the fix, and exactly one PR was requested for it.
    expect(deps.prs).toHaveLength(1);
    expect(fx.branchExists(deps.prs[0].head)).toBe(true);
    expect(fx.fileOnBranch(deps.prs[0].head, "README.md")).toContain("`npm start`");
    expect(deps.prs[0].body).toContain("Evidence Report");
    expect(t.prUrl).toMatch(/pull\/1$/);
    expect(log).toMatch(/Verified: no regressions/);
    // Spend is recorded on the run as the model is used.
    expect(run.costUsd).toBeGreaterThan(0);
  });

  it("rejects a breaking upgrade, feeds the build failure back, and verifies the repair", async () => {
    const runId = await newRun(opts({ deps: true }));
    const deps = testDeps(fx, { agent: (c) => (c.call === 2 ? migrateToHello(c) : undefined) }, { outdated: [FAKELIB_V2] });
    await executeRun(runId, deps);
    const { run, tasks, log } = await load(runId);

    expect(run.status).toBe("succeeded");
    const [t] = tasks;
    expect(t.status).toBe("passed");
    expect(t.attempts).toBe(2);
    expect(t.evidence?.attempts.map((a) => a.ok)).toEqual([false, true]);
    expect(t.evidence?.attempts[0].failure).toMatch(/build: build now fails/);

    // The repair turn was shown the verifier's failure, including the real build output.
    const repairPrompt = deps.llms[0].agentCalls[1].prompt;
    expect(repairPrompt).toContain("<verifier_failure>");
    expect(repairPrompt).toMatch(/lib\.greet is not a function/);

    expect(log).toMatch(/Rejected: build: build now fails/);
    expect(log).toMatch(/Repair attempt 2/);
    expect(fx.fileOnBranch(deps.prs[0].head, "src/app.js")).toContain("lib.hello(");
  });

  it(`gives up after ${MAX_ATTEMPTS} rejected attempts and never opens a PR`, async () => {
    const runId = await newRun(opts({ deps: true }));
    const deps = testDeps(fx, {}, { outdated: [FAKELIB_V2] }); // the agent never fixes the code
    await executeRun(runId, deps);
    const { run, tasks, log } = await load(runId);

    expect(run.status).toBe("succeeded"); // the run completes; the task is honestly reported as failed
    const [t] = tasks;
    expect(t.status).toBe("failed");
    expect(t.evidence?.verdict).toBe("rejected");
    expect(t.evidence?.attempts).toHaveLength(MAX_ATTEMPTS);
    expect(t.error).toMatch(new RegExp(`Not verified after ${MAX_ATTEMPTS} attempt`));
    expect(t.prUrl).toBeNull();
    expect(deps.prs).toHaveLength(0);
    expect(fx.branchExists(`repomedic/upgrade-fakelib-1-0-0-2-0-0-${runId.slice(0, 6)}`)).toBe(false);
    expect(log).toMatch(/Gave up/);
  });

  it("fails a task whose upgrade cannot be installed, and still runs the others", async () => {
    const runId = await newRun(opts({ deps: true, docs: true }));
    const deps = testDeps(fx, { agent: fixReadme }, { outdated: [FAKELIB_V2], bumpOk: false });
    await executeRun(runId, deps);
    const { run, tasks } = await load(runId);

    expect(run.status).toBe("succeeded");
    const byKind = Object.fromEntries(tasks.map((t) => [t.kind, t]));
    expect(byKind.deps.status).toBe("failed");
    expect(byKind.deps.error).toBe("npm could not install the new version");
    expect(byKind.docs.status).toBe("passed");
    expect(deps.prs.map((p) => p.title)).toEqual(["[RepoMedic] Fix 1 stale documentation statements"]);
  });

  it("keeps going when the model errors on one task", async () => {
    const runId = await newRun(opts({ deps: true, docs: true }));
    const deps = testDeps(
      fx,
      {
        agent: async (c) => {
          if (/technical writer/.test(c.system)) throw new Error("model exploded");
          await migrateToHello(c);
        },
      },
      { outdated: [FAKELIB_V2] },
    );
    await executeRun(runId, deps);
    const { run, tasks, log } = await load(runId);

    expect(run.status).toBe("succeeded");
    const byKind = Object.fromEntries(tasks.map((t) => [t.kind, t]));
    expect(byKind.docs.status).toBe("failed");
    expect(byKind.docs.error).toBe("model exploded");
    expect(byKind.deps.status).toBe("passed");
    expect(log).toMatch(/Task failed: model exploded/);
  });

  it("stops the run at the spending limit and leaves no task looking active", async () => {
    const runId = await newRun(opts({ docs: true }));
    // The baseline's semantic docs check costs $0.10 against a $0.05 budget, so the patch agent is refused.
    const deps = testDeps(fx, { agent: fixReadme, costPerCall: 0.1 }, { budgetUsd: 0.05 });
    await executeRun(runId, deps);
    const { run, tasks } = await load(runId);

    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/run budget of \$0\.05 reached/);
    expect(deps.llms[0].agentCalls).toHaveLength(0);
    expect(tasks.every((t) => t.status === "skipped")).toBe(true);
    expect(deps.prs).toHaveLength(0);
  });

  it("honours a cancel that arrives mid-task: nothing is pushed and later tasks are skipped", async () => {
    const runId = await newRun(opts({ deps: true, docs: true }));
    const deps = testDeps(
      fx,
      {
        agent: async (c) => {
          await fixReadme(c);
          // The user presses Cancel while the first task (docs) is being patched.
          await db.update(schema.runs).set({ status: "cancelled" }).where(eq(schema.runs.id, runId));
        },
      },
      { outdated: [FAKELIB_V2] },
    );
    await executeRun(runId, deps);
    const { run, tasks, log } = await load(runId);

    expect(run.status).toBe("cancelled");
    expect(deps.prs).toHaveLength(0);
    expect(tasks.map((t) => t.status)).toEqual(["skipped", "skipped"]);
    expect(deps.llms[0].agentCalls).toHaveLength(1); // the deps task never started
    expect(log).toMatch(/Run cancelled/);
  });

  it("fails cleanly when the repository has no package.json", async () => {
    await fx.cleanup();
    fx = await createFixture({ "README.md": "# not an npm project\n" });
    const runId = await newRun(opts({ docs: true }));
    await executeRun(runId, testDeps(fx, {}));
    const { run } = await load(runId);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/No package\.json/);
  });

  describe("schedules", () => {
    async function newSchedule(nextRunAt: Date, enabled = true) {
      const [s] = await db
        .insert(schema.schedules)
        .values({ repoUrl: "https://github.com/acme/app", owner: "acme", repo: "app", options: opts({ docs: true }), intervalHours: 168, nextRunAt, enabled })
        .returning();
      return s;
    }

    it("turns a due schedule into exactly one queued run, even when two workers tick at once", async () => {
      const s = await newSchedule(new Date(Date.now() - 60_000));
      const [a, b] = await Promise.all([enqueueDueSchedules(), enqueueDueSchedules()]);
      const created = [...a, ...b];
      expect(created).toHaveLength(1);

      const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, created[0]));
      expect(run.status).toBe("queued");
      expect(run.scheduleId).toBe(s.id);
      expect(run.options.agents.docs).toBe(true);

      const [after] = await db.select().from(schema.schedules).where(eq(schema.schedules.id, s.id));
      expect(after.lastRunId).toBe(created[0]);
      const hoursAhead = (after.nextRunAt.getTime() - Date.now()) / 3_600_000;
      expect(hoursAhead).toBeGreaterThan(167);
      expect(hoursAhead).toBeLessThan(169);
    });

    it("ignores schedules that are paused or not yet due", async () => {
      await newSchedule(new Date(Date.now() + 3_600_000));
      await newSchedule(new Date(Date.now() - 60_000), false);
      expect(await enqueueDueSchedules()).toEqual([]);
    });

    it("skips a turn rather than stacking runs while the repository is still being worked on", async () => {
      await newRun(opts({ docs: true })); // acme/app is already running
      const s = await newSchedule(new Date(Date.now() - 60_000));
      expect(await enqueueDueSchedules()).toEqual([]);
      const [after] = await db.select().from(schema.schedules).where(eq(schema.schedules.id, s.id));
      expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    });

    it("a scheduled run goes through the same pipeline as a manual one", async () => {
      await newSchedule(new Date(Date.now() - 60_000));
      const [runId] = await enqueueDueSchedules();
      expect(await claimNextRun()).toBe(runId);
      await executeRun(runId, testDeps(fx, { agent: fixReadme }));
      const { run, tasks } = await load(runId);
      expect(run.status).toBe("succeeded");
      expect(tasks[0].status).toBe("passed");
    });
  });

  describe("work queue", () => {
    it("never hands the same run to two workers (FOR UPDATE SKIP LOCKED)", async () => {
      const a = await newRun(opts({ docs: true }), "queued");
      const b = await newRun(opts({ docs: true }), "queued");
      const claimed = await Promise.all([claimNextRun(), claimNextRun(), claimNextRun()]);
      expect(claimed.filter(Boolean).sort()).toEqual([a, b].sort());
      expect(claimed.filter((x) => x === null)).toHaveLength(1);
    });

    it("marks runs with a stale heartbeat as failed, and leaves live ones alone", async () => {
      const stale = await newRun(opts({ docs: true }));
      const live = await newRun(opts({ docs: true }));
      await db.execute(dsql`UPDATE runs SET heartbeat_at = now() - interval '10 minutes' WHERE id = ${stale}`);
      await db.execute(dsql`UPDATE runs SET heartbeat_at = now() WHERE id = ${live}`);
      expect(await reapStaleRuns(180)).toBe(1);
      const s = (await load(stale)).run;
      expect(s.status).toBe("failed");
      expect(s.error).toMatch(/stopped responding/);
      expect((await load(live)).run.status).toBe("running");
    });
  });
});
