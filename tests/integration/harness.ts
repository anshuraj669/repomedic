// Test harness for running the real orchestrator end to end without network access or API spend.
//
// - GitHub is replaced by a local bare git repository (clone and push are real git operations).
// - The npm registry is replaced by a fixture package ("fakelib") that a fake install writes into node_modules.
// - The model is replaced by a scripted LlmSession: structured calls return canned JSON, and agent turns
//   call the real workspace tools (edit_file, read_file, ...) exactly as the model would.
// Everything else (build/test commands in the sandbox, snapshots, verification, repair loop, evidence,
// database state, events) runs unchanged.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import type { z } from "zod";
import { BudgetExceededError, LlmSession, type Effort } from "@/lib/llm";
import { Workspace } from "@/lib/workspace";
import { defaultDeps, type RunDeps } from "@/agents/orchestrator";
import type { DepsPlan, OutdatedDep } from "@/lib/types";

export const FIXTURE_FILES: Record<string, string> = {
  ".gitignore": "node_modules\n",
  "package.json": JSON.stringify(
    {
      name: "fixture-app",
      version: "1.0.0",
      private: true,
      scripts: { build: "node build.js", test: "node --test --test-reporter=tap test/app.test.js", start: "node src/app.js" },
      dependencies: { fakelib: "^1.0.0" },
    },
    null,
    2,
  ),
  ".repomedic.json": JSON.stringify({ install: "node install.js 1.0.0", docs: ["README.md"] }),
  // Writes the fixture dependency into node_modules, standing in for `npm ci`.
  "install.js": `
const fs = require("fs");
const v = process.argv[2];
fs.mkdirSync("node_modules/fakelib", { recursive: true });
fs.writeFileSync("node_modules/fakelib/package.json", JSON.stringify({ name: "fakelib", version: v, main: "index.js" }));
fs.writeFileSync("node_modules/fakelib/index.js",
  v.startsWith("2.") ? "exports.hello = (n) => 'Hello, ' + n;" : "exports.greet = (n) => 'Hello, ' + n;");
`,
  "src/app.js": `const lib = require("fakelib");\nexports.run = () => lib.greet("world");\n`,
  "build.js": `const app = require("./src/app");\nif (app.run() !== "Hello, world") { console.error("build check failed"); process.exit(1); }\nconsole.log("built");\n`,
  "test/app.test.js": `const test = require("node:test");\nconst assert = require("node:assert");\nconst app = require("../src/app");\ntest("greets", () => assert.strictEqual(app.run(), "Hello, world"));\n`,
  "README.md": "# Fixture app\n\n## Usage\n\nRun `npm run serve` to start the app.\n",
};

export interface Fixture {
  root: string;
  remote: string;
  cleanup(): Promise<void>;
  branchExists(branch: string): boolean;
  fileOnBranch(branch: string, file: string): string;
}

export async function createFixture(files: Record<string, string> = FIXTURE_FILES): Promise<Fixture> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repomedic-it-"));
  const src = path.join(root, "src-repo");
  const remote = path.join(root, "remote.git");
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(src, rel)), { recursive: true });
    await fs.writeFile(path.join(src, rel), content);
  }
  const g = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).toString();
  g(src, "init", "-q", "-b", "main");
  g(src, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
  g(src, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "fixture");
  g(root, "clone", "-q", "--bare", src, remote);
  return {
    root,
    remote,
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
    branchExists: (b) => g(remote, "branch", "--list", b).trim().length > 0,
    fileOnBranch: (b, f) => g(remote, "show", `${b}:${f}`),
  };
}

/** What a scripted agent turn gets: the real tools, the prompt text, and which call this is. */
export interface AgentCall {
  system: string;
  prompt: string;
  call: number;
  tool(name: string, input: Record<string, unknown>): Promise<string>;
}

export interface Script {
  /** Canned structured output, chosen by looking at the system prompt. Default: no docs findings. */
  structured?(system: string): unknown;
  /** One agent session (the SDK tool runner loop). Default: no edits. */
  agent?(c: AgentCall): Promise<void> | void;
  /** Simulated USD cost recorded per model call. */
  costPerCall?: number;
}

export class ScriptedLlm extends LlmSession {
  agentCalls: AgentCall[] = [];
  structuredCalls = 0;

  constructor(
    runId: string,
    private readonly script: Script,
    budgetUsd = 3,
  ) {
    super(runId, budgetUsd);
  }

  private async charge() {
    const usd = this.script.costPerCall ?? 0.01;
    // $20 per million output tokens: express the cost as output tokens so record() prices it.
    await this.record({ output_tokens: Math.round((usd * 1_000_000) / 20), input_tokens: 0 } as Anthropic.Beta.BetaUsage);
  }

  override async structured<T extends z.ZodType>(args: {
    system: string;
    prompt: string;
    schema: T;
    effort?: Effort;
  }): Promise<z.infer<T>> {
    this.guard();
    this.structuredCalls++;
    await this.charge();
    const raw = this.script.structured?.(args.system) ?? { findings: [] };
    return args.schema.parse(raw);
  }

  override async agentWithContent(args: {
    system: string;
    content: Anthropic.Beta.BetaContentBlockParam[];
    tools: BetaRunnableTool<any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  }): Promise<string> {
    this.guard();
    const prompt = args.content
      .filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const call: AgentCall = {
      system: args.system,
      prompt,
      call: this.agentCalls.length + 1,
      tool: async (name, input) => {
        const t = args.tools.find((x) => x.name === name);
        if (!t) throw new Error(`agent used unknown tool ${name}`);
        return String(await (t as unknown as { run: (i: unknown) => Promise<unknown> }).run(input));
      },
    };
    this.agentCalls.push(call);
    await this.script.agent?.(call);
    await this.charge();
    if (this.spentUsd >= this.budgetUsd) throw new BudgetExceededError(`run budget of $${this.budgetUsd.toFixed(2)} reached mid-task`);
    return "- scripted change";
  }
}

export const FAKELIB_V2: OutdatedDep = {
  name: "fakelib",
  current: "1.0.0",
  wanted: "1.0.0",
  latest: "2.0.0",
  type: "dependencies",
  vulnerabilities: [],
};

export function fakelibPlan(): DepsPlan {
  return {
    kind: "deps",
    package: "fakelib",
    from: "1.0.0",
    to: "2.0.0",
    bump: "major",
    vulnerabilities: [],
    breakingChanges: [
      { summary: "greet() was renamed to hello()", affectedApis: ["greet"], migration: "call hello() instead", sourceUrl: null },
    ],
    impactedFiles: [{ path: "src/app.js", reason: "calls lib.greet" }],
    rationale: "Major bump that renames an API this app calls.",
  };
}

export interface TestDeps extends RunDeps {
  prs: Parameters<RunDeps["openPullRequest"]>[0][];
  llms: ScriptedLlm[];
}

export function testDeps(
  fx: Fixture,
  script: Script,
  opts: { budgetUsd?: number; outdated?: OutdatedDep[]; bumpOk?: boolean; canPush?: boolean } = {},
): TestDeps {
  const prs: TestDeps["prs"] = [];
  const llms: ScriptedLlm[] = [];
  return {
    ...defaultDeps,
    prs,
    llms,
    repoInfo: async () => ({ defaultBranch: "main", canPush: opts.canPush ?? true }),
    clone: async (runId, owner, repo, branch) => {
      const dir = path.join(process.env.WORK_DIR!, runId, "base");
      await fs.mkdir(path.dirname(dir), { recursive: true });
      execFileSync("git", ["clone", "-q", "--branch", branch, fx.remote, dir], { stdio: "pipe" });
      execFileSync("git", ["config", "user.name", "RepoMedic"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "bot@example.invalid"], { cwd: dir });
      return new Workspace(dir, owner, repo, fx.remote);
    },
    openPullRequest: async (args) => {
      prs.push(args);
      return `https://github.example/${args.owner}/${args.repo}/pull/${prs.length}`;
    },
    llm: (runId) => {
      const l = new ScriptedLlm(runId, script, opts.budgetUsd);
      llms.push(l);
      return l;
    },
    scanOutdated: async () => opts.outdated ?? [],
    analyzeUpgrade: async () => ({ plan: fakelibPlan(), risk: "medium", sources: [] }),
    bumpDependency: async (ws, plan, say) => {
      await say(`$ fake install ${plan.package}@${plan.to}`);
      if (opts.bumpOk === false) return false;
      execFileSync("node", ["install.js", plan.to], { cwd: ws.dir });
      return true;
    },
  };
}

/** The docs agent's correct fix for the fixture README. */
export async function fixReadme(c: AgentCall) {
  await c.tool("edit_file", { path: "README.md", old_text: "`npm run serve`", new_text: "`npm start`" });
}

/** The deps agent's correct migration for fakelib 2. */
export async function migrateToHello(c: AgentCall) {
  await c.tool("edit_file", { path: "src/app.js", old_text: "lib.greet(", new_text: "lib.hello(" });
}
