import fs from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { logEvent } from "@/lib/events";
import { getRepoInfo, openPullRequest } from "@/lib/github";
import { BudgetExceededError, describeLlmError, LlmSession } from "@/lib/llm";
import { prBody } from "@/lib/report";
import { exec, tail } from "@/lib/sandbox";
import type { Task } from "@/lib/types-db";
import type {
  A11yPlan,
  Attempt,
  Baseline,
  DepsPlan,
  DocsFinding,
  DocsPlan,
  Evidence,
  RepoConfig,
  Snapshot,
  TaskPlan,
} from "@/lib/types";
import { cleanupRun, Workspace } from "@/lib/workspace";
import { analyzeUpgrade, scanOutdated } from "@/scanners/deps";
import { triageAccessibility } from "@/scanners/a11y-triage";
import { checkDocs } from "@/verify/docs";
import { compareSnapshots, takeSnapshot } from "@/verify/snapshot";
import { patchAccessibility, patchDependency, patchDocs } from "./patcher";

export const MAX_ATTEMPTS = 3;

class Cancelled extends Error {}

type Say = (m: string, l?: "info" | "warn" | "error" | "success") => Promise<void>;

/**
 * Everything the pipeline touches outside this process: GitHub, the npm registry and the model.
 * Production uses the real implementations; the integration tests swap in a local git remote,
 * a fake registry and a scripted model, and run the rest of the pipeline unchanged.
 */
export interface RunDeps {
  repoInfo(owner: string, repo: string): Promise<{ defaultBranch: string; canPush: boolean }>;
  clone(runId: string, owner: string, repo: string, branch: string): Promise<Workspace>;
  openPullRequest(args: Parameters<typeof openPullRequest>[0]): Promise<string>;
  llm(runId: string): LlmSession;
  scanOutdated(ws: Workspace): ReturnType<typeof scanOutdated>;
  analyzeUpgrade(...args: Parameters<typeof analyzeUpgrade>): ReturnType<typeof analyzeUpgrade>;
  bumpDependency(ws: Workspace, plan: DepsPlan, say: Say): Promise<boolean>;
}

export const defaultDeps: RunDeps = {
  repoInfo: getRepoInfo,
  clone: (runId, owner, repo, branch) => Workspace.clone(runId, owner, repo, branch),
  openPullRequest,
  llm: (runId) => new LlmSession(runId),
  scanOutdated,
  analyzeUpgrade,
  bumpDependency,
};

interface RunCtx {
  runId: string;
  llm: LlmSession;
  base: Workspace;
  config: RepoConfig;
  baseline: Baseline;
  defaultBranch: string;
  canPush: boolean;
  opts: (typeof schema.runs.$inferSelect)["options"];
  deps: RunDeps;
}

async function setPhase(runId: string, phase: string) {
  await db.update(schema.runs).set({ phase, heartbeatAt: new Date() }).where(eq(schema.runs.id, runId));
}

async function assertNotCancelled(runId: string) {
  const [r] = await db.select({ status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.id, runId));
  if (r?.status === "cancelled") throw new Cancelled("run cancelled");
}

async function updateTask(id: string, patch: Partial<typeof schema.tasks.$inferInsert>) {
  await db.update(schema.tasks).set({ ...patch, updatedAt: new Date() }).where(eq(schema.tasks.id, id));
}

/** Entry point called by the worker for one claimed run. */
export async function executeRun(runId: string, deps: RunDeps = defaultDeps): Promise<void> {
  const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, runId));
  if (!run) return;
  const llm = deps.llm(runId);
  const log = (msg: string, level?: "info" | "warn" | "error" | "success") => logEvent(runId, "orchestrator", msg, { level });

  try {
    await setPhase(runId, "cloning");
    const info = await deps.repoInfo(run.owner, run.repo);
    const branch = run.branch || info.defaultBranch;
    await log(`Cloning ${run.owner}/${run.repo}@${branch}`);
    const base = await deps.clone(runId, run.owner, run.repo, branch);
    const baseSha = await base.headSha();
    await db.update(schema.runs).set({ baseSha, branch }).where(eq(schema.runs.id, runId));

    const pkg = await base.packageJson();
    if (!pkg) throw new Error("No package.json at the repository root. RepoMedic currently supports npm projects.");
    const config = await base.config();
    await logEvent(runId, "orchestrator", "Resolved repository config", { data: config });

    await setPhase(runId, "installing");
    const install = await exec(config.install!, base.dir, { timeoutMs: 10 * 60_000 });
    if (install.exitCode !== 0) throw new Error(`\`${config.install}\` failed:\n${tail(install.output, 30)}`);
    await log(`Dependencies installed in ${(install.durationMs / 1000).toFixed(0)}s`);

    await setPhase(runId, "baseline");
    await logEvent(runId, "verifier", "Measuring baseline: build, tests, accessibility audit, docs drift");
    const snap = await takeSnapshot(base, config, llm, {
      a11y: run.options.agents.a11y,
      docs: run.options.agents.docs,
      screenshots: true,
    });
    const outdated = run.options.agents.deps ? await deps.scanOutdated(base) : [];
    const baseline: Baseline = { ...snap, outdated, config, packageManager: "npm" };
    await db.update(schema.runs).set({ baseline }).where(eq(schema.runs.id, runId));
    await logEvent(runId, "verifier", summarizeSnapshot(baseline, outdated.length), { level: "success" });

    const ctx: RunCtx = {
      runId,
      llm,
      base,
      config,
      baseline,
      defaultBranch: branch,
      canPush: info.canPush,
      opts: run.options,
      deps,
    };
    if (run.options.openPullRequests && !info.canPush) {
      await log("The configured GitHub token cannot push to this repository; patches will be shown here instead of opened as PRs.", "warn");
    }

    await assertNotCancelled(runId);
    await setPhase(runId, "planning");
    const tasks = await planTasks(ctx);
    if (!tasks.length) {
      await log("Nothing to fix: no outdated dependencies, accessibility violations or stale docs were found.", "success");
    }

    for (const task of tasks) {
      await assertNotCancelled(runId);
      await setPhase(runId, `task ${task.position + 1}/${tasks.length}`);
      await runTask(ctx, task).catch(async (err) => {
        if (err instanceof Cancelled || err instanceof BudgetExceededError) throw err;
        const msg = describeLlmError(err);
        await updateTask(task.id, { status: "failed", error: msg });
        await logEvent(runId, "orchestrator", `Task failed: ${msg}`, { level: "error", taskId: task.id });
      });
    }

    await assertNotCancelled(runId);
    await db
      .update(schema.runs)
      .set({ status: "succeeded", phase: "done", finishedAt: new Date() })
      .where(and(eq(schema.runs.id, runId), eq(schema.runs.status, "running")));
    await log(`Run finished. Model spend: $${llm.spentUsd.toFixed(2)}`, "success");
  } catch (err) {
    const cancelled = err instanceof Cancelled;
    const msg = describeLlmError(err);
    await db
      .update(schema.runs)
      .set({
        status: cancelled ? "cancelled" : "failed",
        phase: cancelled ? "cancelled" : "failed",
        error: cancelled ? null : msg,
        finishedAt: new Date(),
      })
      .where(eq(schema.runs.id, runId));
    // Tasks still waiting, and the one that was in flight, must not be left looking active.
    await db
      .update(schema.tasks)
      .set({ status: "skipped", error: cancelled ? "run cancelled" : `run stopped: ${msg}`, updatedAt: new Date() })
      .where(and(eq(schema.tasks.runId, runId), inArray(schema.tasks.status, ["planned", "patching", "verifying"])));
    await log(cancelled ? "Run cancelled" : `Run failed: ${msg}`, cancelled ? "warn" : "error");
  } finally {
    await cleanupRun(runId).catch(() => {});
  }
}

function summarizeSnapshot(s: Snapshot, outdated: number) {
  const parts = [
    `build ${s.build.skipped ? "n/a" : s.build.ok ? "passes" : "FAILS"}`,
    `tests ${s.test.skipped ? "n/a" : s.test.tests ? `${s.test.tests.passed} passed/${s.test.tests.failed} failed` : s.test.ok ? "pass" : "FAIL"}`,
  ];
  if (s.a11y) parts.push(s.a11y.skipped ? `a11y n/a (${s.a11y.skipped})` : `${s.a11y.total} WCAG violations`);
  if (s.docs) parts.push(s.docs.skipped ? "docs n/a" : `${s.docs.findings.length} stale doc statements`);
  parts.push(`${outdated} outdated packages`);
  return `Baseline: ${parts.join(" · ")}`;
}

/** Turns the baseline into an ordered task list: safest, highest-value work first. */
async function planTasks(ctx: RunCtx): Promise<Task[]> {
  const { runId, llm, base, baseline, opts } = ctx;
  const planned: { kind: Task["kind"]; title: string; risk: Task["risk"]; plan: TaskPlan }[] = [];

  if (opts.agents.deps && baseline.outdated.length) {
    const candidates = baseline.outdated.slice(0, opts.maxUpgrades);
    await logEvent(runId, "deps-agent", `Reading release notes for ${candidates.map((c) => c.name).join(", ")}`);
    const analyses = await Promise.all(
      candidates.map((dep) =>
        ctx.deps.analyzeUpgrade(dep, base, llm).catch(async (err) => {
          await logEvent(runId, "deps-agent", `Could not analyze ${dep.name}: ${describeLlmError(err)}`, { level: "warn" });
          return null;
        }),
      ),
    );
    const rank = { low: 0, medium: 1, high: 2 };
    for (const a of analyses
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((x, y) => rank[x.risk] - rank[y.risk] || y.plan.vulnerabilities.length - x.plan.vulnerabilities.length)) {
      planned.push({
        kind: "deps",
        title: `Upgrade ${a.plan.package} ${a.plan.from} → ${a.plan.to}`,
        risk: a.risk,
        plan: a.plan,
      });
      await logEvent(
        runId,
        "deps-agent",
        `${a.plan.package}: ${a.risk} risk, ${a.plan.breakingChanges.length} breaking change(s), ${a.plan.impactedFiles.length} file(s) affected`,
        { data: { sources: a.sources, rationale: a.plan.rationale } },
      );
    }
  }

  if (opts.agents.a11y && baseline.a11y && !baseline.a11y.skipped && baseline.a11y.total > 0) {
    await logEvent(runId, "a11y-agent", `Triaging ${baseline.a11y.total} violations by root cause`);
    const plan = await triageAccessibility(baseline.a11y, base, llm);
    const severe = (baseline.a11y.byImpact.critical ?? 0) + (baseline.a11y.byImpact.serious ?? 0);
    planned.push({
      kind: "a11y",
      title: `Fix ${baseline.a11y.total} accessibility violations (${plan.groups.length} root causes)`,
      risk: "low",
      plan,
    });
    await logEvent(runId, "a11y-agent", `${plan.groups.length} root causes; ${severe} serious/critical nodes`, {
      data: plan.groups,
    });
  }

  if (opts.agents.docs && baseline.docs && baseline.docs.findings.length) {
    planned.push({
      kind: "docs",
      title: `Fix ${baseline.docs.findings.length} stale documentation statements`,
      risk: "low",
      plan: { kind: "docs", findings: baseline.docs.findings },
    });
  }

  // Accessibility and docs fixes are low-risk and high-value; run them before upgrades.
  const order = { a11y: 0, docs: 1, deps: 2 };
  planned.sort((a, b) => order[a.kind] - order[b.kind]);

  if (!planned.length) return [];
  const rows = await db
    .insert(schema.tasks)
    .values(planned.map((p, i) => ({ ...p, runId, position: i })))
    .returning();
  await logEvent(runId, "orchestrator", `Plan: ${rows.map((r) => r.title).join(" → ")}`, { level: "success" });
  return rows;
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
}

/** One task: patch → verify → repair loop → docs sync → evidence → PR. */
async function runTask(ctx: RunCtx, task: Task): Promise<void> {
  const { runId, llm, baseline, config } = ctx;
  const agent = `${task.kind}-agent`;
  const say = (msg: string, level?: "info" | "warn" | "error" | "success", data?: unknown) =>
    logEvent(runId, agent, msg, { level, taskId: task.id, data });
  const branch = `repomedic/${slug(task.title)}-${runId.slice(0, 6)}`;
  const ws = await ctx.base.fork(`task-${task.position}`, branch);

  await updateTask(task.id, { status: "patching" });
  await say(`Started on branch ${branch}`);

  if (task.plan.kind === "deps") {
    const ok = await ctx.deps.bumpDependency(ws, task.plan, say);
    if (!ok) return updateTask(task.id, { status: "failed", error: "npm could not install the new version" });
  }

  const attempts: Attempt[] = [];
  let failure: string | undefined;
  let after: Snapshot | undefined;
  let summary = "";
  const wantA11y = Boolean(baseline.a11y && !baseline.a11y.skipped);
  const isDocsTask = task.plan.kind === "docs";
  // Low-risk upgrades with no identified code impact get verified once before spending an agent turn.
  let freeCheckPending =
    task.plan.kind === "deps" && task.plan.breakingChanges.length === 0 && task.plan.impactedFiles.length === 0;

  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const skipAgent = freeCheckPending;
    freeCheckPending = false;
    if (!skipAgent) {
      await updateTask(task.id, { status: "patching", attempts: n });
      await say(n === 1 ? "Patching" : `Repair attempt ${n}: ${firstLine(failure)}`);
      const result = await patchFor(task, { ws, config, llm, previousFailure: failure, onActivity: (t) => say(t) }, baseline);
      summary = result.summary;
    } else {
      await say("No code impact predicted; verifying the bump as-is");
    }

    await updateTask(task.id, { status: "verifying" });
    await say("Verifying: build, tests, accessibility audit");
    after = await takeSnapshot(ws, config, llm, { a11y: wantA11y, docs: isDocsTask });
    const { checks, regressed } = compareSnapshots(baseline, after);
    const goal = await goalMet(ws, task.plan, baseline, after);
    const files = await ws.changedFiles();
    const ok = !regressed && goal.ok;
    attempts.push({ n, ok, failure: ok ? undefined : goal.ok ? describeRegression(checks, after) : goal.reason, filesChanged: files });
    await say(
      ok ? "Verified: no regressions and the goal is met" : `Rejected: ${attempts[attempts.length - 1].failure}`,
      ok ? "success" : "warn",
      checks,
    );
    if (ok) break;
    failure = attempts[attempts.length - 1].failure + "\n\n" + failureContext(after);
    if (skipAgent) {
      attempts.pop(); // the free verification doesn't count as an attempt
      n--;
    }
  }

  if (!after) return;
  const verified = attempts[attempts.length - 1]?.ok ?? false;

  // Cross-check: did this change make any docs wrong? If so, fix them in the same branch.
  let docsUpdated: string[] = [];
  if (ctx.opts.agents.docs && config.docs?.length && verified && !isDocsTask) {
    const changed = await ws.changedFiles();
    const docsNow = await checkDocs(ws, config, llm, changed);
    // Only drift this change caused belongs in this PR. Deterministic findings have stable keys, so
    // "new since baseline" is meaningful for them; model findings vary between runs, so they are
    // only pulled in when they are about the upgraded package itself.
    const known = new Set((baseline.docs?.findings ?? []).filter((f) => f.source === "check").map(findingKey));
    const pkgNames =
      task.plan.kind === "deps" ? [task.plan.package, task.plan.package.replace(/^@[\w-]+\//, "")].map((n) => n.toLowerCase()) : [];
    const related = docsNow.findings.filter(
      (f) =>
        (f.source === "check" && !known.has(findingKey(f))) ||
        pkgNames.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(`${f.claim} ${f.reality}`)),
    );
    if (related.length) {
      await logEvent(runId, "docs-agent", `${related.length} doc statement(s) affected by this change; updating`, {
        taskId: task.id,
        data: related,
      });
      const res = await patchDocs(
        { ws, config, llm, onActivity: (t) => logEvent(runId, "docs-agent", t, { taskId: task.id }) },
        related,
        `The branch "${task.title}" changed the code. Bring the docs in line with it.`,
      );
      docsUpdated = res.edited;
    }
    after.docs = docsUpdated.length ? await checkDocs(ws, config, llm, changed) : docsNow;
  }

  const { checks } = compareSnapshots(baseline, after);
  const filesChanged = await ws.changedFiles();
  const diff = await ws.diff();
  const evidence: Evidence = {
    before: stripScreens(baseline),
    after: stripScreens(after),
    crossChecks: checks,
    verdict: verified ? "verified" : "rejected",
    attempts,
    docsUpdated,
    filesChanged,
    summary: summary || defaultSummary(task.plan),
  };

  if (!verified) {
    await updateTask(task.id, {
      status: "failed",
      diff,
      evidence,
      error: `Not verified after ${attempts.length} attempt(s): ${attempts[attempts.length - 1]?.failure ?? "unknown"}`,
    });
    await say("Gave up: the change could not be verified, so no PR was opened", "error");
    return;
  }

  let prUrl: string | null = null;
  // A cancel that arrived while this task was verifying must stop it before anything is pushed.
  await assertNotCancelled(runId);
  if (ctx.opts.openPullRequests && ctx.canPush && filesChanged.length) {
    try {
      await ws.commitAndPush(branch, `${task.title}\n\nVerified by RepoMedic.`);
      prUrl = await ctx.deps.openPullRequest({
        owner: ws.owner,
        repo: ws.repo,
        head: branch,
        base: ctx.defaultBranch,
        title: `[RepoMedic] ${task.title}`,
        body: prBody({ ...task, risk: task.risk }, evidence, process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL}/runs/${runId}` : null),
      });
      await say(`Opened ${prUrl}`, "success");
    } catch (err) {
      await say(`Verified, but opening the PR failed: ${describeLlmError(err)}`, "warn");
    }
  }
  await updateTask(task.id, { status: "passed", diff, evidence, prUrl });
  if (!filesChanged.length) await say("Verified with no file changes needed", "success");
}

async function bumpDependency(ws: Workspace, plan: DepsPlan, say: Say): Promise<boolean> {
  const pkg = (await ws.packageJson()) ?? {};
  const range =
    ((pkg.dependencies ?? {}) as Record<string, string>)[plan.package] ??
    ((pkg.devDependencies ?? {}) as Record<string, string>)[plan.package] ??
    "";
  const prefix = range.startsWith("~") ? "~" : /^\d/.test(range) ? "" : "^";
  const isDev = plan.package in ((pkg.devDependencies ?? {}) as Record<string, string>);
  const cmd = `npm install ${isDev ? "--save-dev " : ""}${plan.package}@${prefix}${plan.to}`;
  await say(`$ ${cmd}`);
  const r = await exec(cmd, ws.dir, { timeoutMs: 8 * 60_000 });
  if (r.exitCode !== 0) {
    await say(`Install failed:\n${tail(r.output, 20)}`, "error");
    return false;
  }
  return true;
}

function patchFor(task: Task, pctx: Parameters<typeof patchDependency>[0], baseline: Baseline) {
  const plan = task.plan;
  if (plan.kind === "deps") return patchDependency(pctx, plan);
  if (plan.kind === "a11y") return patchAccessibility(pctx, plan, baseline.a11y?.screenshots);
  return patchDocs(pctx, (plan as DocsPlan).findings, "Fix the following documentation drift.");
}

async function goalMet(
  ws: Workspace,
  plan: TaskPlan,
  before: Snapshot,
  after: Snapshot,
): Promise<{ ok: boolean; reason?: string }> {
  if (plan.kind === "deps") {
    try {
      const installed = JSON.parse(
        await fs.readFile(path.join(ws.dir, "node_modules", plan.package, "package.json"), "utf8"),
      ).version as string;
      if (installed !== plan.to) return { ok: false, reason: `installed ${plan.package} is ${installed}, expected ${plan.to}` };
    } catch {
      return { ok: false, reason: `${plan.package} is not installed` };
    }
    return { ok: true };
  }
  if (plan.kind === "a11y") {
    if (!after.a11y || after.a11y.skipped) return { ok: false, reason: `accessibility audit could not run: ${after.a11y?.skipped}` };
    const b = before.a11y?.total ?? 0;
    if (after.a11y.total >= b) return { ok: false, reason: `violations did not go down (${b} → ${after.a11y.total})` };
    return { ok: true };
  }
  // Every provable finding must be fixed, and the edit must not introduce new ones (e.g. a broken code fence).
  const beforeKeys = new Set((before.docs?.findings ?? []).filter((f) => f.source === "check").map(findingKey));
  const remaining = (after.docs?.findings ?? []).filter((f) => f.source === "check");
  const introduced = remaining.filter((f) => !beforeKeys.has(findingKey(f)));
  if (introduced.length) {
    return { ok: false, reason: `the edit introduced new problems: ${introduced.map((f) => `${f.file}: ${f.reality}`).join("; ")}` };
  }
  if (remaining.length) {
    return { ok: false, reason: `still stale: ${remaining.map((f) => `${f.claim} (${f.reality})`).join("; ")}` };
  }
  return { ok: true };
}

function describeRegression(checks: Evidence["crossChecks"], after: Snapshot): string {
  const bad = checks.filter((c) => c.status === "regressed");
  return bad.map((c) => `${c.name}: ${c.detail}`).join("; ") || `checks failing (build ok=${after.build.ok}, tests ok=${after.test.ok})`;
}

/** What the repair attempt needs to see: failing output and remaining violations. */
function failureContext(after: Snapshot): string {
  const parts: string[] = [];
  if (!after.build.ok && !after.build.skipped) parts.push(`Build output:\n${tail(after.build.outputTail, 40)}`);
  if (!after.test.ok && !after.test.skipped) parts.push(`Test output:\n${tail(after.test.outputTail, 40)}`);
  if (after.a11y && !after.a11y.skipped && after.a11y.total) {
    parts.push(
      "Remaining accessibility violations:\n" +
        after.a11y.rules.map((r) => `- [${r.impact}] ${r.id}: ${r.help} (${r.count}) ${r.targets.slice(0, 4).join(" | ")}`).join("\n"),
    );
  }
  return parts.join("\n\n");
}

function firstLine(s?: string) {
  return (s ?? "").split("\n")[0].slice(0, 200);
}

function findingKey(f: DocsFinding) {
  return `${f.file}|${f.claim.toLowerCase()}`;
}

function stripScreens<T extends Snapshot>(s: T): Snapshot {
  return {
    build: s.build,
    test: s.test,
    a11y: s.a11y ? { ...s.a11y, screenshots: undefined } : undefined,
    docs: s.docs,
  };
}

function defaultSummary(plan: TaskPlan): string {
  if (plan.kind === "deps") return `Bumped ${plan.package} to ${plan.to}; no code changes were required.`;
  if (plan.kind === "a11y") return `Fixed ${(plan as A11yPlan).groups.length} accessibility root causes.`;
  return "Updated documentation to match the code.";
}
