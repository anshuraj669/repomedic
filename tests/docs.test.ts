import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Workspace } from "@/lib/workspace";
import { deterministicDocsCheck } from "@/verify/docs";

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "repomedic-docs-"));
  await fs.mkdir(path.join(dir, "src"));
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ scripts: { dev: "next dev", build: "next build" }, dependencies: { next: "^16.0.0", react: "^19.0.0" } }),
  );
  await fs.writeFile(path.join(dir, "src", "config.ts"), "export const key = process.env.STRIPE_SECRET_KEY;\n");
  await fs.writeFile(
    path.join(dir, "README.md"),
    [
      "# Shop",
      "Built with Next.js 14 and React 18.",
      "## Setup",
      "Run `npm run dev`, then `npm run seed`.",
      "Set `STRIPE_SECRET_KEY` and `LEGACY_API_TOKEN`.",
      "Config lives in `src/config.ts` and `src/settings.ts`.",
      "Read the next 2 sections first.",
    ].join("\n"),
  );
  execFileSync("git", ["init", "-q"], { cwd: dir });
});

afterAll(() => fs.rm(dir, { recursive: true, force: true }));

describe("deterministicDocsCheck", () => {
  it("finds provably stale statements and nothing else", async () => {
    const ws = new Workspace(dir, "acme", "shop");
    const findings = await deterministicDocsCheck(ws, { docs: ["README.md"] });
    const claims = findings.map((f) => f.claim).sort();
    expect(claims).toEqual(["Next.js 14", "React 18", "`npm run seed`", "`src/settings.ts`", "environment variable `LEGACY_API_TOKEN`"].sort());
    expect(findings.find((f) => f.claim === "Next.js 14")?.section).toBe("Shop");
    expect(findings.find((f) => f.claim === "`npm run seed`")?.section).toBe("Setup");
  });
});

describe("markdown integrity", () => {
  it("flags an unclosed code fence (the corruption a bad edit can cause)", async () => {
    await fs.writeFile(path.join(dir, "BROKEN.md"), "# T\n```bash\nnpm test\n```\nnpm test\n```\n");
    const ws = new Workspace(dir, "acme", "shop");
    const findings = await deterministicDocsCheck(ws, { docs: ["BROKEN.md"] });
    expect(findings.map((f) => f.claim)).toContain("code fences");
  });
});

describe("Workspace.resolve", () => {
  it("blocks path traversal and .git access", () => {
    const ws = new Workspace(dir, "acme", "shop");
    expect(() => ws.resolve("../etc/passwd")).toThrow(/escapes/);
    expect(() => ws.resolve("/etc/passwd")).toThrow(/escapes/);
    expect(() => ws.resolve(".git/config")).toThrow(/off limits/);
    expect(ws.resolve("src/config.ts")).toBe(path.join(dir, "src/config.ts"));
  });
});
