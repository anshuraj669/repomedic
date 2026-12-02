import type { LlmSession } from "@/lib/llm";
import { runCheck } from "@/lib/sandbox";
import type { CrossCheck, RepoConfig, Snapshot } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";
import { auditAccessibility } from "./a11y";
import { checkDocs } from "./docs";

export interface SnapshotOptions {
  a11y: boolean;
  docs: boolean;
  screenshots?: boolean;
  focusFiles?: string[];
}

/** Build, test, accessibility and docs, measured on one working copy. */
export async function takeSnapshot(
  ws: Workspace,
  config: RepoConfig,
  llm: LlmSession,
  opts: SnapshotOptions,
): Promise<Snapshot> {
  const build = await runCheck(config.build, ws.dir, 8 * 60_000, "build");
  const test = await runCheck(config.test, ws.dir, 8 * 60_000, "test");
  const snap: Snapshot = { build, test };
  if (opts.a11y) {
    snap.a11y = build.ok
      ? await auditAccessibility(ws, config, { screenshots: opts.screenshots }).catch((err) => ({
          skipped: `audit failed: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`,
          total: 0,
          byImpact: {},
          rules: [],
          routes: [],
        }))
      : { skipped: "build failed, app could not be served", total: 0, byImpact: {}, rules: [], routes: [] };
  }
  if (opts.docs) snap.docs = await checkDocs(ws, config, llm, opts.focusFiles);
  return snap;
}

/**
 * Compares two snapshots. Any regression in build, tests or accessibility
 * rejects the change, whatever the task was meant to fix.
 */
export function compareSnapshots(before: Snapshot, after: Snapshot): { checks: CrossCheck[]; regressed: boolean } {
  const checks: CrossCheck[] = [];

  if (after.build.skipped) checks.push({ name: "build", status: "skipped", detail: after.build.skipped });
  else if (before.build.ok && !after.build.ok)
    checks.push({ name: "build", status: "regressed", detail: `build now fails (exit ${after.build.exitCode})` });
  else if (!before.build.ok && after.build.ok)
    checks.push({ name: "build", status: "improved", detail: "build was failing and now passes" });
  else
    checks.push({
      name: "build",
      status: after.build.ok ? "pass" : "fail",
      detail: after.build.ok ? `passes (${(after.build.durationMs / 1000).toFixed(1)}s)` : "still failing (was failing before)",
    });

  if (after.test.skipped) checks.push({ name: "tests", status: "skipped", detail: after.test.skipped });
  else {
    const bf = before.test.tests?.failed ?? (before.test.ok ? 0 : 1);
    const af = after.test.tests?.failed ?? (after.test.ok ? 0 : 1);
    const counts = after.test.tests ? `${after.test.tests.passed} passed, ${after.test.tests.failed} failed` : `exit ${after.test.exitCode}`;
    if (af > bf || (before.test.ok && !after.test.ok))
      checks.push({ name: "tests", status: "regressed", detail: `${counts} (before: ${fmtTests(before)})` });
    else if (af < bf) checks.push({ name: "tests", status: "improved", detail: `${counts} (before: ${fmtTests(before)})` });
    else checks.push({ name: "tests", status: after.test.ok ? "pass" : "fail", detail: counts });
  }

  if (after.a11y) {
    if (after.a11y.skipped) checks.push({ name: "accessibility", status: "skipped", detail: after.a11y.skipped });
    else if (before.a11y && !before.a11y.skipped) {
      const b = before.a11y.total;
      const a = after.a11y.total;
      const worseSevere =
        (after.a11y.byImpact.critical ?? 0) > (before.a11y.byImpact.critical ?? 0) ||
        (after.a11y.byImpact.serious ?? 0) > (before.a11y.byImpact.serious ?? 0);
      if (a > b || worseSevere)
        checks.push({ name: "accessibility", status: "regressed", detail: `${b} → ${a} WCAG violations` });
      else if (a < b) checks.push({ name: "accessibility", status: "improved", detail: `${b} → ${a} WCAG violations` });
      else checks.push({ name: "accessibility", status: "unchanged", detail: `${a} WCAG violations` });
    } else checks.push({ name: "accessibility", status: "pass", detail: `${after.a11y.total} WCAG violations` });
  }

  if (after.docs) {
    if (after.docs.skipped) checks.push({ name: "docs", status: "skipped", detail: after.docs.skipped });
    else {
      // Only deterministic findings are counted: they are reproducible. Model-review findings are reported alongside.
      const b = provable(before.docs?.findings);
      const a = provable(after.docs.findings);
      const bm = (before.docs?.findings.length ?? 0) - b;
      const am = after.docs.findings.length - a;
      checks.push({
        name: "docs",
        status: a < b ? "improved" : a > b ? "regressed" : a === 0 ? "pass" : "unchanged",
        detail: `${b} → ${a} provably stale statements (model review: ${bm} → ${am})`,
      });
    }
  }

  // Docs drift is reported but does not block: the docs agent fixes it in the same PR.
  const regressed = checks.some((c) => c.status === "regressed" && c.name !== "docs");
  return { checks, regressed };
}

function fmtTests(s: Snapshot) {
  return s.test.tests ? `${s.test.tests.passed} passed, ${s.test.tests.failed} failed` : `exit ${s.test.exitCode}`;
}

export function provable(findings: { source: string }[] | undefined): number {
  return (findings ?? []).filter((f) => f.source === "check").length;
}
