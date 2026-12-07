/**
 * Reliability benchmark: runs RepoMedic on a list of public repositories through a deployment's API
 * and writes the measured outcome of every run to benchmark/results.json and benchmark/RESULTS.md.
 *
 *   REPOMEDIC_URL=https://repomedic-production.up.railway.app ADMIN_TOKEN=... npx tsx scripts/benchmark.ts
 *
 * Pull requests are always off: the benchmark only reads the repositories. Every number in the report
 * comes from the runs' stored evidence (build, tests, axe-core audit, docs checks), not from the model.
 * Re-run with --report-only to rebuild the report from benchmark/results.json without starting runs.
 */
import fs from "node:fs/promises";
import path from "node:path";

const BASE = (process.env.REPOMEDIC_URL ?? "http://localhost:3000").replace(/\/$/, "");
const ADMIN = process.env.ADMIN_TOKEN ?? "";
const DIR = path.resolve(__dirname, "../benchmark");
const MAX_IN_FLIGHT = 4; // the API refuses more than 6 active runs
const POLL_MS = 15_000;
const RUN_TIMEOUT_MS = 30 * 60_000;

interface RepoEntry {
  repo: string; // owner/name
  agents?: { deps: boolean; a11y: boolean; docs: boolean };
  maxUpgrades?: number;
}

interface CrossCheck { name: string; status: string; detail: string }
interface Attempt { n: number; ok: boolean; failure?: string }
interface TaskJson {
  kind: "deps" | "a11y" | "docs";
  title: string;
  status: string;
  attempts: number;
  error: string | null;
  evidence: { verdict: string; attempts: Attempt[]; crossChecks: CrossCheck[] } | null;
}
interface RunJson {
  id: string;
  status: string;
  error: string | null;
  costUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
  baseSha: string | null;
  baseline: {
    build: { ok: boolean; skipped?: string };
    test: { ok: boolean; skipped?: string; tests?: { passed: number; failed: number } };
    a11y?: { skipped?: string; total: number };
    docs?: { skipped?: string; findings: { source: string }[] };
    outdated: unknown[];
  } | null;
}

export interface RepoResult {
  repo: string;
  runId: string | null;
  runUrl: string | null;
  sha: string | null;
  status: string;
  error: string | null;
  baseline: { build: string; tests: string; a11y: string; docs: string; outdated: number } | null;
  tasks: number;
  verified: number;
  rejected: number; // the verifier refused it after every attempt
  couldNotApply: number; // e.g. the new version could not be installed
  skipped: number;
  repaired: number; // verified only after a rejected attempt was fed back
  blockedAttempts: number; // attempts the verifier rejected (regressions or unmet goals)
  regressionsCaught: number; // of those, ones where build/tests/accessibility got worse
  a11y: { before: number; after: number } | null;
  docs: { before: number; after: number } | null;
  minutes: number | null;
  costUsd: number;
}

async function api<T>(p: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${p}`, {
    ...init,
    headers: { "content-type": "application/json", "x-repomedic-admin": ADMIN, ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${p}: ${res.status} ${(body as { error?: string }).error ?? ""}`);
  return body as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runOne(entry: RepoEntry): Promise<RepoResult> {
  const options = {
    agents: entry.agents ?? { deps: true, a11y: true, docs: true },
    maxUpgrades: entry.maxUpgrades ?? 2,
    openPullRequests: false,
  };
  let id: string;
  try {
    ({ id } = await api<{ id: string }>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ repoUrl: `https://github.com/${entry.repo}`, options }),
    }));
  } catch (err) {
    return empty(entry.repo, "not started", (err as Error).message);
  }
  console.log(`started ${entry.repo}: ${BASE}/runs/${id}`);
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  for (;;) {
    const { run, tasks } = await api<{ run: RunJson; tasks: TaskJson[] }>(`/api/runs/${id}`);
    if (!["queued", "running"].includes(run.status)) {
      const r = summarize(entry.repo, run, tasks);
      console.log(`finished ${entry.repo}: ${r.status}, ${r.verified}/${r.tasks} verified, $${r.costUsd.toFixed(2)}`);
      return r;
    }
    if (Date.now() > deadline) {
      await api(`/api/runs/${id}/cancel`, { method: "POST" }).catch(() => {});
      return { ...summarize(entry.repo, run, tasks), status: "timed out" };
    }
    await sleep(POLL_MS);
  }
}

function empty(repo: string, status: string, error: string | null): RepoResult {
  return {
    repo, runId: null, runUrl: null, sha: null, status, error, baseline: null, tasks: 0, verified: 0, rejected: 0,
    couldNotApply: 0, skipped: 0, repaired: 0, blockedAttempts: 0, regressionsCaught: 0, a11y: null, docs: null,
    minutes: null, costUsd: 0,
  };
}

export function summarize(repo: string, run: RunJson, tasks: TaskJson[]): RepoResult {
  const b = run.baseline;
  const provable = (f?: { source: string }[]) => (f ?? []).filter((x) => x.source === "check").length;
  const attempts = tasks.flatMap((t) => t.evidence?.attempts ?? []);
  const blocked = attempts.filter((a) => !a.ok);
  const a11yTask = tasks.find((t) => t.kind === "a11y" && t.evidence);
  const docsTask = tasks.find((t) => t.kind === "docs" && t.evidence);
  const nums = (detail?: string) => detail?.match(/(\d+) → (\d+)/)?.slice(1).map(Number);
  const a11yNums = nums(a11yTask?.evidence?.crossChecks.find((c) => c.name === "accessibility")?.detail);
  const docsNums = nums(docsTask?.evidence?.crossChecks.find((c) => c.name === "docs")?.detail);
  return {
    repo,
    runId: run.id,
    runUrl: `${BASE}/runs/${run.id}`,
    sha: run.baseSha,
    status: run.status,
    error: run.error,
    baseline: b && {
      build: b.build.skipped ? "n/a" : b.build.ok ? "passing" : "failing",
      tests: b.test.skipped ? "n/a" : b.test.tests ? `${b.test.tests.passed}/${b.test.tests.passed + b.test.tests.failed}` : b.test.ok ? "passing" : "failing",
      a11y: !b.a11y ? "off" : b.a11y.skipped ? "n/a" : String(b.a11y.total),
      docs: !b.docs ? "off" : b.docs.skipped ? "n/a" : String(provable(b.docs.findings)),
      outdated: b.outdated.length,
    },
    tasks: tasks.length,
    verified: tasks.filter((t) => t.status === "passed").length,
    rejected: tasks.filter((t) => t.status === "failed" && t.evidence?.verdict === "rejected").length,
    couldNotApply: tasks.filter((t) => t.status === "failed" && !t.evidence).length,
    skipped: tasks.filter((t) => t.status === "skipped").length,
    repaired: tasks.filter((t) => t.status === "passed" && (t.evidence?.attempts.length ?? 0) > 1).length,
    blockedAttempts: blocked.length,
    regressionsCaught: blocked.filter((a) => /^(build|tests|accessibility):/.test(a.failure ?? "")).length,
    a11y: a11yNums ? { before: a11yNums[0], after: a11yNums[1] } : null,
    docs: docsNums ? { before: docsNums[0], after: docsNums[1] } : null,
    minutes: run.startedAt && run.finishedAt ? (new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 60_000 : null,
    costUsd: run.costUsd,
  };
}

export function report(results: RepoResult[], when: string): string {
  const sum = (f: (r: RepoResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const ran = results.filter((r) => r.runId);
  const tasks = sum((r) => r.tasks);
  const verified = sum((r) => r.verified);
  const decided = verified + sum((r) => r.rejected);
  const mins = ran.map((r) => r.minutes ?? 0).filter(Boolean);
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const lines = [
    "# RepoMedic reliability benchmark",
    "",
    `Run on ${when} against ${BASE}, pull requests off. Reproduce with \`npx tsx scripts/benchmark.ts\` (see the script header).`,
    "Every number below is read from each run's stored evidence: real builds, test runs, axe-core audits and deterministic docs checks.",
    "",
    "## Summary",
    "",
    `- **Repositories:** ${results.length} (${ran.length} runs completed or stopped with a recorded reason)`,
    `- **Changes attempted:** ${tasks}`,
    `- **Verified:** ${verified} (${pct(verified, tasks)} of attempted; ${pct(verified, decided)} of those that reached verification)`,
    `- **Rejected by the verifier after every repair attempt:** ${sum((r) => r.rejected)} (no PR would have been opened)`,
    `- **Could not be applied** (e.g. the new version would not install): ${sum((r) => r.couldNotApply)}`,
    `- **Verified only after a repair:** ${sum((r) => r.repaired)}`,
    `- **Attempts the verifier blocked:** ${sum((r) => r.blockedAttempts)}, of which **${sum((r) => r.regressionsCaught)} were regressions** (build, tests or accessibility got worse)`,
    `- **Accessibility:** ${sum((r) => r.a11y?.before ?? 0)} → ${sum((r) => r.a11y?.after ?? 0)} WCAG violations in verified fixes`,
    `- **Docs:** ${sum((r) => r.docs?.before ?? 0)} → ${sum((r) => r.docs?.after ?? 0)} provably stale statements in verified fixes`,
    `- **Time per run:** median ${mins.length ? median(mins).toFixed(1) : "–"} min · **Model spend:** $${sum((r) => r.costUsd).toFixed(2)} total, $${(sum((r) => r.costUsd) / Math.max(ran.length, 1)).toFixed(2)} per run`,
    "",
    "## Per repository",
    "",
    "| Repository | Baseline (build · tests · WCAG · stale docs · outdated) | Verified | Rejected | Not applied | Repaired | Blocked attempts | Time | Cost | Run |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...results.map((r) => {
      const b = r.baseline;
      const base = b ? `${b.build} · ${b.tests} · ${b.a11y} · ${b.docs} · ${b.outdated}` : r.error ?? r.status;
      const link = r.runUrl ? `[${r.status}](${r.runUrl})` : r.status;
      return `| [${r.repo}](https://github.com/${r.repo})${r.sha ? ` @${r.sha.slice(0, 7)}` : ""} | ${base} | ${r.verified}/${r.tasks} | ${r.rejected} | ${r.couldNotApply} | ${r.repaired} | ${r.blockedAttempts} | ${r.minutes ? `${r.minutes.toFixed(1)} min` : "–"} | $${r.costUsd.toFixed(2)} | ${link} |`;
    }),
    "",
    "Runs that failed before planning (for example a repository whose own build or install fails in the sandbox) are listed with their recorded reason rather than left out.",
  ];
  return lines.join("\n") + "\n";
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

async function main() {
  await fs.mkdir(DIR, { recursive: true });
  const out = path.join(DIR, "results.json");
  let results: RepoResult[];
  if (process.argv.includes("--report-only")) {
    results = JSON.parse(await fs.readFile(out, "utf8"));
  } else {
    if (!ADMIN) throw new Error("Set ADMIN_TOKEN (the deployment's admin key).");
    const repos: RepoEntry[] = JSON.parse(await fs.readFile(path.join(DIR, "repos.json"), "utf8"));
    results = new Array(repos.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(MAX_IN_FLIGHT, repos.length) }, async () => {
        while (next < repos.length) {
          const i = next++;
          results[i] = await runOne(repos[i]).catch((err) => empty(repos[i].repo, "error", (err as Error).message));
          await fs.writeFile(out, JSON.stringify(results.filter(Boolean), null, 2));
        }
      }),
    );
    await fs.writeFile(out, JSON.stringify(results, null, 2));
  }
  await fs.writeFile(path.join(DIR, "RESULTS.md"), report(results, new Date().toISOString().slice(0, 10)));
  console.log(`wrote ${path.join(DIR, "RESULTS.md")}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
