import semver from "semver";
import { z } from "zod";
import { exec } from "@/lib/sandbox";
import { fetchRepoFile, parseRepoUrl, releaseNotesBetween } from "@/lib/github";
import type { LlmSession } from "@/lib/llm";
import type { DepsPlan, OutdatedDep } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";

/** `npm outdated` + `npm audit`, merged per package. */
export async function scanOutdated(ws: Workspace): Promise<OutdatedDep[]> {
  const pkg = (await ws.packageJson()) ?? {};
  const devDeps = (pkg.devDependencies ?? {}) as Record<string, string>;
  const outdated = await exec("npm outdated --json --long", ws.dir, { timeoutMs: 120_000 });
  let parsed: Record<string, { current?: string; wanted: string; latest: string; type?: string }> = {};
  try {
    parsed = JSON.parse(outdated.output.slice(outdated.output.indexOf("{")) || "{}");
  } catch {
    parsed = {};
  }

  const audit = await exec("npm audit --json", ws.dir, { timeoutMs: 120_000 });
  const vulnsByPkg = new Map<string, OutdatedDep["vulnerabilities"]>();
  try {
    const report = JSON.parse(audit.output.slice(audit.output.indexOf("{")));
    for (const [name, v] of Object.entries<{ severity: string; via: unknown[] }>(report.vulnerabilities ?? {})) {
      const list = v.via
        .filter((x): x is { source: number; title: string; severity: string; url?: string } => typeof x === "object" && x !== null)
        .map((x) => ({ id: x.url?.split("/").pop() ?? String(x.source), severity: x.severity, title: x.title }));
      if (list.length) vulnsByPkg.set(name, list);
    }
  } catch {
    /* no lockfile or registry unreachable: vulnerabilities unknown */
  }

  const result: OutdatedDep[] = [];
  for (const [name, info] of Object.entries(parsed)) {
    if (!info.current || !semver.valid(info.current) || !semver.valid(info.latest)) continue;
    if (!semver.gt(info.latest, info.current)) continue;
    result.push({
      name,
      current: info.current,
      wanted: info.wanted,
      latest: info.latest,
      type: info.type === "devDependencies" || name in devDeps ? "devDependencies" : "dependencies",
      vulnerabilities: vulnsByPkg.get(name) ?? [],
    });
  }
  return result.sort(priority);
}

/** Vulnerable first, then runtime deps, then smallest jump. */
function priority(a: OutdatedDep, b: OutdatedDep): number {
  const v = Number(b.vulnerabilities.length > 0) - Number(a.vulnerabilities.length > 0);
  if (v) return v;
  const t = Number(a.type === "devDependencies") - Number(b.type === "devDependencies");
  if (t) return t;
  return bumpRank(a) - bumpRank(b);
}

export function bumpOf(d: Pick<OutdatedDep, "current" | "latest">): DepsPlan["bump"] {
  const diff = semver.diff(d.current, d.latest);
  return diff === "major" || diff === "premajor" ? "major" : diff === "minor" || diff === "preminor" ? "minor" : "patch";
}
function bumpRank(d: OutdatedDep) {
  return { patch: 0, minor: 1, major: 2 }[bumpOf(d)];
}

async function registryRepo(name: string): Promise<{ owner: string; repo: string } | null> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name).replace("%40", "@")}/latest`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const meta = (await res.json()) as { repository?: string | { url?: string } };
    const raw = typeof meta.repository === "string" ? meta.repository : meta.repository?.url;
    if (!raw) return null;
    const cleaned = raw.replace(/^git\+/, "").replace(/^github:/, "https://github.com/").replace(/^git:\/\//, "https://");
    return parseRepoUrl(cleaned.replace(/^ssh:\/\/git@github\.com/, "https://github.com"));
  } catch {
    return null;
  }
}

/** Release notes (GitHub releases, else CHANGELOG.md) between the two versions. */
export async function fetchChangelog(dep: OutdatedDep): Promise<{ text: string; sources: string[] }> {
  const gh = await registryRepo(dep.name);
  if (!gh) return { text: "", sources: [] };
  const inRange = (tag: string) => {
    // Monorepo tags look like "pkg@1.2.3"; plain ones like "v1.2.3".
    const at = tag.lastIndexOf("@");
    if (at > 0 && !tag.slice(0, at).endsWith(dep.name.split("/").pop()!)) return false;
    const v = semver.coerce(at > 0 ? tag.slice(at + 1) : tag, { includePrerelease: false });
    return Boolean(v && semver.gt(v, dep.current) && semver.lte(v, dep.latest) && !semver.prerelease(tag.replace(/^v/, "")));
  };
  try {
    const notes = await releaseNotesBetween(gh.owner, gh.repo, inRange);
    if (notes.length) {
      return {
        text: notes.map((n) => `## ${n.tag}\n${n.body}`).join("\n\n"),
        sources: notes.map((n) => n.url),
      };
    }
  } catch {
    /* fall through to CHANGELOG */
  }
  const changelog = await fetchRepoFile(gh.owner, gh.repo, "CHANGELOG.md");
  if (changelog) {
    const start = changelog.indexOf(dep.latest);
    const end = changelog.indexOf(dep.current);
    const slice = start >= 0 && end > start ? changelog.slice(start, end) : changelog.slice(0, 30_000);
    return { text: slice.slice(0, 40_000), sources: [`https://github.com/${gh.owner}/${gh.repo}/blob/HEAD/CHANGELOG.md`] };
  }
  return { text: "", sources: [] };
}

/** Where and how the package is used in the repo, as grep hits with line context. */
export async function findUsages(ws: Workspace, name: string): Promise<{ path: string; lines: string[] }[]> {
  const files = (await ws.listFiles()).filter((f) => /\.(m?[jt]sx?|cjs|vue|svelte)$/.test(f));
  const needle = new RegExp(`(from\\s+['"]${escape(name)}(/[^'"]*)?['"]|require\\(['"]${escape(name)}(/[^'"]*)?['"]\\)|import\\(['"]${escape(name)})`);
  const hits: { path: string; lines: string[] }[] = [];
  for (const f of files) {
    const content = await ws.read(f).catch(() => "");
    if (!needle.test(content)) continue;
    const lines = content.split("\n");
    const ident = importedIdentifiers(content, name);
    const interesting = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => needle.test(l) || ident.some((id) => l.includes(id)))
      .slice(0, 25)
      .map(({ l, i }) => `${i + 1}: ${l.trim()}`);
    hits.push({ path: f, lines: interesting });
  }
  return hits;
}

function importedIdentifiers(content: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`import\\s+([^;]+?)\\s+from\\s+['"]${escape(name)}(?:/[^'"]*)?['"]`, "g");
  for (const m of content.matchAll(re)) {
    for (const part of m[1].replace(/[{}*]/g, " ").split(/[\s,]+/)) {
      if (/^[A-Za-z_$][\w$]*$/.test(part) && part !== "as" && part !== "type") out.push(part);
    }
  }
  return [...new Set(out)];
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

const ImpactSchema = z.object({
  breakingChanges: z.array(
    z.object({
      summary: z.string(),
      affectedApis: z.array(z.string()),
      migration: z.string().describe("Concrete code change needed, or 'none' if no action"),
      sourceUrl: z.string().nullable(),
    }),
  ),
  impactedFiles: z.array(z.object({ path: z.string(), reason: z.string() })),
  risk: z.enum(["low", "medium", "high"]),
  rationale: z.string().describe("Two sentences max: why this risk level, grounded in the usages shown"),
});

/** Changelog agent + impact agent in one grounded call. */
export async function analyzeUpgrade(
  dep: OutdatedDep,
  ws: Workspace,
  llm: LlmSession,
): Promise<{ plan: DepsPlan; risk: "low" | "medium" | "high"; sources: string[] }> {
  const [changelog, usages] = await Promise.all([fetchChangelog(dep), findUsages(ws, dep.name)]);
  const out = await llm.structured({
    schema: ImpactSchema,
    effort: "medium",
    system:
      "You are a dependency upgrade analyst. From release notes and the repository's actual usages, list only " +
      "breaking changes that could matter between the two versions, and which repository files are affected. " +
      "Ground every impacted file in the usages provided; never invent a file. If notes are missing, say so in " +
      "the rationale and rate risk from the semver jump and how widely the package is used.",
    prompt: [
      `Package: ${dep.name}`,
      `Upgrade: ${dep.current} -> ${dep.latest} (${bumpOf(dep)}; ${dep.type})`,
      dep.vulnerabilities.length
        ? `Known vulnerabilities fixed by upgrading: ${dep.vulnerabilities.map((v) => `${v.severity}: ${v.title}`).join("; ")}`
        : "No known vulnerabilities in the current version.",
      `\n<release_notes sources="${changelog.sources.join(" ")}">\n${changelog.text.slice(0, 60_000) || "(none found)"}\n</release_notes>`,
      `\n<usages>\n${usages.map((u) => `### ${u.path}\n${u.lines.join("\n")}`).join("\n\n") || "(no direct imports found)"}\n</usages>`,
    ].join("\n"),
  });
  const knownPaths = new Set(usages.map((u) => u.path));
  return {
    risk: out.risk,
    sources: changelog.sources,
    plan: {
      kind: "deps",
      package: dep.name,
      from: dep.current,
      to: dep.latest,
      bump: bumpOf(dep),
      vulnerabilities: dep.vulnerabilities,
      breakingChanges: out.breakingChanges,
      impactedFiles: out.impactedFiles.filter((f) => knownPaths.has(f.path)),
      rationale: out.rationale,
    },
  };
}
