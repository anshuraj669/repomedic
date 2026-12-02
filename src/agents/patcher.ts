import type Anthropic from "@anthropic-ai/sdk";
import type { LlmSession } from "@/lib/llm";
import type { A11yPlan, DepsPlan, DocsFinding, RepoConfig } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";
import { workspaceTools } from "./tools";

const BASE_RULES = `
You are working in a real repository checked out on a branch. Make the smallest correct change that achieves the goal.
- Read files before editing them, and search for every usage before changing an API.
- Keep the existing code style. Do not reformat unrelated code, rename things, or add dependencies.
- Do not edit lockfiles, CI config, or tests in order to make them pass; fix the code instead.
- When available, use run_check to confirm the build and tests pass before you finish.
- Finish with a short plain-text summary of what you changed and why (3-6 bullet points). No preamble.`.trim();

function checksFor(config: RepoConfig): Record<string, string> {
  const c: Record<string, string> = {};
  if (config.build) c.build = config.build;
  if (config.test) c.test = config.test;
  return c;
}

export interface PatchContext {
  ws: Workspace;
  config: RepoConfig;
  llm: LlmSession;
  previousFailure?: string;
  onActivity?: (text: string) => Promise<void>;
}

async function runAgent(
  ctx: PatchContext,
  system: string,
  prompt: string | Anthropic.Beta.BetaContentBlockParam[],
  writablePaths?: string[],
): Promise<{ summary: string; edited: string[] }> {
  const edited = new Set<string>();
  const tools = workspaceTools(ctx.ws, {
    checks: checksFor(ctx.config),
    onEdit: (p) => edited.add(p),
    writablePaths,
  });
  const repair = ctx.previousFailure
    ? `\n\nA previous attempt was rejected by the verifier. Fix the cause shown below; your earlier edits are already in the working tree.\n<verifier_failure>\n${ctx.previousFailure.slice(0, 8000)}\n</verifier_failure>`
    : "";
  const content: Anthropic.Beta.BetaContentBlockParam[] =
    typeof prompt === "string" ? [{ type: "text", text: prompt + repair }] : [...prompt, { type: "text", text: repair || " " }];

  const summary = await ctx.llm.agentWithContent({
    system: `${system}\n\n${BASE_RULES}`,
    content,
    tools,
    effort: "high",
    maxIterations: 40,
    onTurn: async (msg) => {
      for (const b of msg.content) {
        if (b.type === "tool_use") {
          const input = b.input as Record<string, unknown>;
          const arg = (input.path ?? input.pattern ?? input.check ?? input.prefix ?? "") as string;
          await ctx.onActivity?.(`${b.name}${arg ? ` ${String(arg).slice(0, 120)}` : ""}`);
        }
      }
    },
  });
  return { summary, edited: [...edited] };
}

export async function patchDependency(ctx: PatchContext, plan: DepsPlan) {
  const system =
    "You are a dependency upgrade engineer. The package version has already been bumped and installed. " +
    "Adapt the repository code to the new version's API so the build and tests pass with no behaviour change.";
  const prompt = [
    `Upgraded ${plan.package} from ${plan.from} to ${plan.to} (${plan.bump}).`,
    plan.breakingChanges.length
      ? `Breaking changes identified from the release notes:\n${plan.breakingChanges
          .map((b) => `- ${b.summary}\n  APIs: ${b.affectedApis.join(", ") || "n/a"}\n  Migration: ${b.migration}`)
          .join("\n")}`
      : "No breaking changes were identified in the release notes; verify with the build and tests.",
    plan.impactedFiles.length
      ? `Files likely affected:\n${plan.impactedFiles.map((f) => `- ${f.path}: ${f.reason}`).join("\n")}`
      : "",
    "If nothing needs changing after checking, make no edits and say so.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return runAgent(ctx, system, prompt);
}

export async function patchAccessibility(
  ctx: PatchContext,
  plan: A11yPlan,
  screenshots: Record<string, string> = {},
) {
  const system =
    "You are an accessibility engineer fixing WCAG 2.2 AA violations found by axe-core in a running app. " +
    "Fix causes at the source (shared tokens and components first). Use semantic HTML before ARIA. " +
    "Write alt text that describes the image's purpose in context; use alt=\"\" only for purely decorative images. " +
    "For contrast, adjust colors minimally so text reaches 4.5:1 (3:1 for large text) and keep the visual design.";
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const [route, dataUrl] of Object.entries(screenshots).slice(0, 2)) {
    const b64 = dataUrl.split(",")[1];
    if (!b64) continue;
    blocks.push({ type: "text", text: `Screenshot of route ${route} before fixes:` });
    blocks.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
  }
  blocks.push({
    type: "text",
    text:
      "Violation groups to fix, highest impact first:\n" +
      plan.groups
        .map(
          (g, i) =>
            `${i + 1}. [${g.impact}] ${g.rootCause} (rules: ${g.ruleIds.join(", ")}; ${g.count} nodes)\n   Likely files: ${
              g.likelyFiles.join(", ") || "unknown, search for the selectors"
            }\n   Strategy: ${g.fixStrategy}`,
        )
        .join("\n"),
  });
  return runAgent(ctx, system, blocks);
}

export async function patchDocs(ctx: PatchContext, findings: DocsFinding[], reason: string) {
  const docFiles = [...new Set(findings.map((f) => f.file))];
  const system =
    "You are a technical writer keeping documentation accurate. Edit only the documentation files listed. " +
    "Make surgical edits to the wrong statements; do not rewrite sections, change tone, or add new sections.";
  const prompt = [
    reason,
    "Statements that no longer match the code:",
    ...findings.map((f) => `- ${f.file} > ${f.section}: "${f.claim}" — actually: ${f.reality}`),
    "Verify each against the source with read_file/search_code before editing. Skip any that turn out to be correct.",
  ].join("\n");
  return runAgent({ ...ctx, previousFailure: undefined }, system, prompt, docFiles);
}
