import type { Evidence, Task } from "@/lib/types-db";

const ICON: Record<string, string> = {
  pass: "✅",
  improved: "📈",
  unchanged: "➖",
  regressed: "❌",
  fail: "⚠️",
  skipped: "⏭️",
};

/** Pull request body: what changed, and the measured evidence that it is safe. */
export function prBody(task: Task, evidence: Evidence, runUrl: string | null): string {
  const lines: string[] = [];
  lines.push(`## ${task.title}`, "");
  lines.push(evidence.summary, "");
  const plan = task.plan;
  if (plan.kind === "deps") {
    lines.push(`**Upgrade:** \`${plan.package}\` ${plan.from} → ${plan.to} (${plan.bump}) · **Risk:** ${task.risk}`);
    if (plan.vulnerabilities.length) {
      lines.push(`**Fixes vulnerabilities:** ${plan.vulnerabilities.map((v) => `${v.severity} — ${v.title}`).join("; ")}`);
    }
    if (plan.breakingChanges.length) {
      lines.push("", "**Breaking changes handled**");
      for (const b of plan.breakingChanges) lines.push(`- ${b.summary}${b.sourceUrl ? ` ([notes](${b.sourceUrl}))` : ""}`);
    }
    lines.push("", `_Why this risk level:_ ${plan.rationale}`);
  }
  lines.push("", "### Evidence Report", "", "| Check | Result | Detail |", "|---|---|---|");
  for (const c of evidence.crossChecks) {
    lines.push(`| ${c.name} | ${ICON[c.status] ?? ""} ${c.status} | ${c.detail.replace(/\|/g, "\\|")} |`);
  }
  if (evidence.docsUpdated.length) {
    lines.push("", `**Docs kept in sync:** ${evidence.docsUpdated.map((d) => `\`${d}\``).join(", ")}`);
  }
  lines.push(
    "",
    `Verified in ${evidence.attempts.length} attempt${evidence.attempts.length === 1 ? "" : "s"}. ` +
      "Every number above was measured by running this branch's build, tests and an axe-core audit of the served app.",
  );
  if (runUrl) lines.push("", `[Full run log](${runUrl})`);
  lines.push("", "<sub>Opened by RepoMedic. Review before merging.</sub>");
  return lines.join("\n");
}
