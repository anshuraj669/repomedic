import { z } from "zod";
import type { LlmSession } from "@/lib/llm";
import type { A11yPlan, A11yReport } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";

const TriageSchema = z.object({
  groups: z.array(
    z.object({
      rootCause: z.string().describe("One shared cause, e.g. 'muted text color token fails contrast'"),
      ruleIds: z.array(z.string()),
      impact: z.enum(["minor", "moderate", "serious", "critical", "unknown"]),
      count: z.number().int(),
      likelyFiles: z.array(z.string()).describe("Repository paths most likely to contain the fix"),
      fixStrategy: z.string(),
    }),
  ),
});

/** Groups axe violations by root cause and maps them to source files. */
export async function triageAccessibility(report: A11yReport, ws: Workspace, llm: LlmSession): Promise<A11yPlan> {
  const files = (await ws.listFiles()).filter(
    (f) => /\.(tsx|jsx|html|vue|svelte|css|scss)$/.test(f) && !f.startsWith("node_modules/"),
  );
  const out = await llm.structured({
    schema: TriageSchema,
    effort: "medium",
    system:
      "You are an accessibility engineer. Group axe-core WCAG violations by shared root cause (one CSS token or " +
      "component often explains many nodes), order groups by user impact, and map each to the source files most " +
      "likely to contain the fix. Only name files from the provided list.",
    prompt: [
      "<violations>",
      ...report.rules.map(
        (r) => `- [${r.impact}] ${r.id} on ${r.route}: ${r.help} (${r.count} nodes) targets: ${r.targets.join(" | ")}`,
      ),
      "</violations>",
      `<files>\n${files.slice(0, 400).join("\n")}\n</files>`,
    ].join("\n"),
  });
  const known = new Set(files);
  return {
    kind: "a11y",
    groups: out.groups.map((g) => ({ ...g, likelyFiles: g.likelyFiles.filter((f) => known.has(f)) })),
  };
}
