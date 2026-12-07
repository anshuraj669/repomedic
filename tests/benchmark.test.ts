import { describe, expect, it } from "vitest";
import { report, summarize } from "../scripts/benchmark";

const run = {
  id: "11111111-1111-4111-8111-111111111111",
  status: "succeeded",
  error: null,
  costUsd: 0.8,
  startedAt: "2026-12-07T10:00:00Z",
  finishedAt: "2026-12-07T10:05:00Z",
  baseSha: "abcdef1234567",
  baseline: {
    build: { ok: true },
    test: { ok: true, tests: { passed: 5, failed: 0 } },
    a11y: { total: 20 },
    docs: { findings: [{ source: "check" }, { source: "check" }, { source: "model" }] },
    outdated: [1, 2, 3],
  },
};
const ev = (attempts: { ok: boolean; failure?: string }[], checks: { name: string; status: string; detail: string }[] = []) => ({
  verdict: attempts[attempts.length - 1].ok ? "verified" : "rejected",
  attempts: attempts.map((a, i) => ({ n: i + 1, ...a })),
  crossChecks: checks,
});
const tasks = [
  { kind: "a11y" as const, title: "a11y", status: "passed", attempts: 1, error: null,
    evidence: ev([{ ok: true }], [{ name: "accessibility", status: "improved", detail: "20 → 0 WCAG violations" }]) },
  { kind: "deps" as const, title: "zod", status: "passed", attempts: 2, error: null,
    evidence: ev([{ ok: false, failure: "build: build now fails (exit 1)" }, { ok: true }]) },
  { kind: "deps" as const, title: "react", status: "failed", attempts: 3, error: "x",
    evidence: ev([{ ok: false, failure: "tests: 4 passed, 1 failed" }, { ok: false, failure: "installed react is 18" }, { ok: false, failure: "tests: 4 passed, 1 failed" }]) },
  { kind: "deps" as const, title: "vite", status: "failed", attempts: 0, error: "npm could not install the new version", evidence: null },
];

describe("benchmark metrics", () => {
  const r = summarize("acme/app", run, tasks);

  it("counts outcomes from stored evidence", () => {
    expect(r).toMatchObject({ tasks: 4, verified: 2, rejected: 1, couldNotApply: 1, repaired: 1, blockedAttempts: 4, regressionsCaught: 3 });
    expect(r.a11y).toEqual({ before: 20, after: 0 });
    expect(r.baseline).toEqual({ build: "passing", tests: "5/5", a11y: "20", docs: "2", outdated: 3 });
    expect(r.minutes).toBe(5);
  });

  it("writes a report with totals and a row per repository", () => {
    const md = report([r], "2026-12-07");
    expect(md).toContain("**Verified:** 2 (50% of attempted; 67% of those that reached verification)");
    expect(md).toContain("**3 were regressions**");
    expect(md).toContain("[acme/app](https://github.com/acme/app) @abcdef1");
  });
});
