import { z } from "zod";
import type { LlmSession } from "@/lib/llm";
import type { DocsFinding, DocsReport, RepoConfig } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";

const CODE_EXT = /\.(m?[jt]sx?|cjs|json|ya?ml|toml|env\.example)$/;

/**
 * Deterministic checks: references in docs that provably don't match the repo.
 * - `npm run <script>` where the script doesn't exist
 * - relative file paths in backticks/links that don't exist
 * - ENV_VARS documented but never read by the code
 * - "<Package> <major>" version claims that contradict package.json
 */
export async function deterministicDocsCheck(ws: Workspace, config: RepoConfig): Promise<DocsFinding[]> {
  const findings: DocsFinding[] = [];
  const pkg = (await ws.packageJson()) ?? {};
  const scripts = Object.keys((pkg.scripts ?? {}) as Record<string, string>);
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) } as Record<string, string>;
  const files = await ws.listFiles();
  const fileSet = new Set(files);
  const code = (
    await Promise.all(
      files
        .filter((f) => CODE_EXT.test(f) && !f.startsWith("node_modules/") && !/lock/.test(f))
        .slice(0, 400)
        .map((f) => ws.read(f).catch(() => "")),
    )
  ).join("\n");

  for (const doc of config.docs ?? []) {
    let text: string;
    try {
      text = await ws.read(doc);
    } catch {
      continue;
    }
    const sectionAt = (idx: number) => {
      const before = text.slice(0, idx).match(/^#{1,6}\s+(.+)$/gm);
      return before ? before[before.length - 1].replace(/^#+\s+/, "") : "(top)";
    };

    // Structural integrity: an unclosed code fence swallows the rest of the document when rendered.
    const fences = text.match(/^\s*(```|~~~)/gm)?.length ?? 0;
    if (fences % 2 === 1) {
      findings.push({
        file: doc,
        section: "(document)",
        claim: "code fences",
        reality: `${fences} code fence markers: one block is never closed`,
        severity: "high",
        source: "check",
      });
    }

    for (const m of text.matchAll(/npm run ([\w:.-]+)/g)) {
      if (!scripts.includes(m[1])) {
        findings.push({
          file: doc,
          section: sectionAt(m.index ?? 0),
          claim: `\`npm run ${m[1]}\``,
          reality: `package.json has no "${m[1]}" script (available: ${scripts.join(", ") || "none"})`,
          severity: "high",
          source: "check",
        });
      }
    }

    for (const m of text.matchAll(/`((?:\.\/)?(?:src|app|lib|docs|pages|components|public|scripts)\/[\w./-]+)`/g)) {
      const p = m[1].replace(/^\.\//, "");
      const isDir = files.some((f) => f.startsWith(p.endsWith("/") ? p : `${p}/`));
      if (!fileSet.has(p) && !isDir) {
        findings.push({
          file: doc,
          section: sectionAt(m.index ?? 0),
          claim: `\`${m[1]}\``,
          reality: "this path does not exist in the repository",
          severity: "medium",
          source: "check",
        });
      }
    }

    const envVars = new Set([...text.matchAll(/`([A-Z][A-Z0-9]*_[A-Z0-9_]{2,})`/g)].map((m) => m[1]));
    for (const v of envVars) {
      if (!code.includes(v)) {
        findings.push({
          file: doc,
          section: sectionAt(text.indexOf(v)),
          claim: `environment variable \`${v}\``,
          reality: "no code in the repository reads this variable",
          severity: "medium",
          source: "check",
        });
      }
    }

    for (const [name, range] of Object.entries(deps)) {
      const actualMajor = range.match(/(\d+)/)?.[1];
      if (!actualMajor) continue;
      const label = name.replace(/^@[\w-]+\//, "");
      if (label.length < 3) continue;
      const re = new RegExp(`\\b${escapeRe(label)}(\\.js)?\\s+(v)?(\\d+)(\\.\\d+)*\\b`, "gi");
      for (const m of text.matchAll(re)) {
        // Only treat it as a version claim when it looks like one ("Next.js 14", "React 18", "react v18",
        // "zod 3.22"), so prose such as "the next 2 steps" is ignored.
        const properNoun = m[0][0] === m[0][0].toUpperCase() && m[0][0] !== m[0][0].toLowerCase();
        const looksLikeVersion = Boolean(m[1] || m[2] || m[4] || properNoun);
        if (looksLikeVersion && m[3] !== actualMajor) {
          findings.push({
            file: doc,
            section: sectionAt(m.index ?? 0),
            claim: m[0],
            reality: `package.json depends on ${name}@${range}`,
            severity: "high",
            source: "check",
          });
        }
      }
    }
  }
  return dedupe(findings);
}

const LlmFindings = z.object({
  findings: z.array(
    z.object({
      file: z.string(),
      section: z.string(),
      claim: z.string().describe("The exact statement in the docs that is wrong"),
      reality: z.string().describe("What the code actually does, citing the file that proves it"),
      severity: z.enum(["low", "medium", "high"]),
    }),
  ),
});

/** Semantic drift the regexes can't catch (renamed functions, changed defaults, removed features). */
export async function semanticDocsCheck(
  ws: Workspace,
  config: RepoConfig,
  llm: LlmSession,
  focusFiles: string[] = [],
): Promise<DocsFinding[]> {
  const docs = config.docs ?? [];
  if (!docs.length) return [];
  const docBlocks = await Promise.all(
    docs.map(async (d) => `<doc path="${d}">\n${(await ws.read(d).catch(() => "")).slice(0, 20_000)}\n</doc>`),
  );
  const files = (await ws.listFiles()).filter((f) => CODE_EXT.test(f) && !/lock/.test(f));
  const ranked = [...new Set([...focusFiles.filter((f) => files.includes(f)), ...files])].slice(0, 40);
  let budget = 120_000;
  const codeBlocks: string[] = [];
  for (const f of ranked) {
    const content = await ws.read(f).catch(() => "");
    if (content.length > budget) continue;
    budget -= content.length;
    codeBlocks.push(`<file path="${f}">\n${content}\n</file>`);
  }
  const out = await llm.structured({
    schema: LlmFindings,
    effort: "medium",
    system:
      "You audit project documentation against source code. Report only statements in the docs that the code " +
      "provably contradicts: wrong commands, wrong function or component names or signatures, wrong defaults, " +
      "removed or renamed options, wrong versions. Each finding must cite the code that proves it in `reality`. " +
      "Do not report style issues, missing documentation, or anything you cannot prove from the files given. " +
      "An empty list is the correct answer when the docs are accurate.",
    prompt: `${docBlocks.join("\n\n")}\n\n<source>\n${codeBlocks.join("\n\n")}\n</source>`,
  });
  return out.findings.filter((f) => docs.includes(f.file)).map((f) => ({ ...f, source: "model" as const }));
}

export async function checkDocs(
  ws: Workspace,
  config: RepoConfig,
  llm: LlmSession,
  focusFiles: string[] = [],
): Promise<DocsReport> {
  if (!config.docs?.length) return { skipped: "no documentation files found", findings: [] };
  const [det, sem] = await Promise.all([
    deterministicDocsCheck(ws, config),
    semanticDocsCheck(ws, config, llm, focusFiles),
  ]);
  return { findings: dedupe([...det, ...sem]) };
}

function dedupe(list: DocsFinding[]): DocsFinding[] {
  const seen = new Set<string>();
  return list.filter((f) => {
    const k = `${f.file}|${f.claim.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
