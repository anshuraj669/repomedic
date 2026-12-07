import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { env } from "@/lib/env";
import { authedRemote, redact } from "@/lib/github";
import type { RepoConfig } from "@/lib/types";

const execFileP = promisify(execFile);

/** git runs with host env (needs no secrets: the token travels only in the remote URL argument). */
export async function git(cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  try {
    const { stdout } = await execFileP("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 50 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: "0", NODE_ENV: "production" },
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new Error(redact(`git ${args[0]} failed: ${e.stderr || e.message}`));
  }
}

export class Workspace {
  constructor(
    public readonly dir: string,
    public readonly owner: string,
    public readonly repo: string,
    /** Where branches are pushed. Defaults to the authenticated GitHub remote; tests use a local bare repo. */
    private readonly pushRemote?: string,
  ) {}

  static async clone(runId: string, owner: string, repo: string, branch: string): Promise<Workspace> {
    const dir = path.join(env().WORK_DIR, runId, "base");
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(path.dirname(dir), { recursive: true });
    await git(path.dirname(dir), [
      "clone",
      "--depth=1",
      "--branch",
      branch,
      authedRemote(owner, repo),
      dir,
    ]);
    // Don't leave the token in .git/config.
    await git(dir, ["remote", "set-url", "origin", `https://github.com/${owner}/${repo}.git`]);
    await git(dir, ["config", "user.name", "RepoMedic"]);
    await git(dir, ["config", "user.email", "repomedic-bot@users.noreply.github.com"]);
    return new Workspace(dir, owner, repo);
  }

  /** A full copy (including installed node_modules) for one task, on its own branch. */
  async fork(name: string, branch: string): Promise<Workspace> {
    const dir = path.join(path.dirname(this.dir), name);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.cp(this.dir, dir, { recursive: true, verbatimSymlinks: true });
    await git(dir, ["checkout", "-q", "-b", branch]);
    return new Workspace(dir, this.owner, this.repo, this.pushRemote);
  }

  async headSha(): Promise<string> {
    return (await git(this.dir, ["rev-parse", "HEAD"])).trim();
  }

  /** Diff of the working tree vs HEAD, excluding lockfiles (shown separately as a stat). */
  async diff(): Promise<string> {
    await git(this.dir, ["add", "-A"]);
    return git(this.dir, ["diff", "--cached", "--", ".", ":(exclude)package-lock.json"]);
  }

  async changedFiles(): Promise<string[]> {
    await git(this.dir, ["add", "-A"]);
    const out = await git(this.dir, ["diff", "--cached", "--name-only"]);
    return out.split("\n").filter(Boolean);
  }

  async commitAndPush(branch: string, message: string): Promise<void> {
    await git(this.dir, ["add", "-A"]);
    await git(this.dir, ["commit", "-q", "-m", message]);
    const remote = this.pushRemote ?? authedRemote(this.owner, this.repo);
    await git(this.dir, ["push", "-q", remote, `HEAD:refs/heads/${branch}`], 180_000);
  }

  resolve(rel: string): string {
    const target = path.resolve(this.dir, rel);
    const relative = path.relative(this.dir, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`path escapes the repository: ${rel}`);
    }
    if (relative.split(path.sep)[0] === ".git") throw new Error("the .git directory is off limits");
    return target;
  }

  async read(rel: string): Promise<string> {
    return fs.readFile(this.resolve(rel), "utf8");
  }

  async write(rel: string, content: string): Promise<void> {
    const target = this.resolve(rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
  }

  async exists(rel: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(rel));
      return true;
    } catch {
      return false;
    }
  }

  /** Tracked + untracked files that git doesn't ignore. */
  async listFiles(): Promise<string[]> {
    const out = await git(this.dir, ["ls-files", "--cached", "--others", "--exclude-standard"]);
    return out.split("\n").filter(Boolean);
  }

  async packageJson(): Promise<Record<string, unknown> | null> {
    try {
      return JSON.parse(await this.read("package.json"));
    } catch {
      return null;
    }
  }

  /** Reads `.repomedic.json` and fills gaps from package.json scripts. */
  async config(): Promise<RepoConfig> {
    let file: RepoConfig = {};
    if (await this.exists(".repomedic.json")) {
      try {
        file = JSON.parse(await this.read(".repomedic.json"));
      } catch {
        file = {};
      }
    }
    const pkg = await this.packageJson();
    const scripts = (pkg?.scripts ?? {}) as Record<string, string>;
    const hasLock = await this.exists("package-lock.json");
    const docs = file.docs ?? (await this.defaultDocs());
    return {
      install: file.install ?? (hasLock ? "npm ci" : "npm install"),
      build: file.build !== undefined ? file.build : scripts.build ? "npm run build" : null,
      test:
        file.test !== undefined
          ? file.test
          : scripts.test && !/no test specified/.test(scripts.test)
            ? "npm test"
            : null,
      start: file.start !== undefined ? file.start : detectStart(pkg ?? {}),
      port: file.port,
      routes: file.routes ?? ["/"],
      docs,
    };
  }

  private async defaultDocs(): Promise<string[]> {
    const files = await this.listFiles();
    return files
      .filter((f) => /^(readme|contributing|changelog)\.md$/i.test(f) || /^docs\/.*\.mdx?$/i.test(f))
      .filter((f) => !/^changelog/i.test(path.basename(f)))
      .slice(0, 12);
  }
}

export async function cleanupRun(runId: string) {
  await fs.rm(path.join(env().WORK_DIR, runId), { recursive: true, force: true });
}

/**
 * How to serve the built app on $PORT for the accessibility audit, when `.repomedic.json` doesn't say.
 * Vite apps usually have no `start` script (and `vite` alone is the dev server on a fixed port), so they
 * are served with `vite preview` on the port the auditor picks.
 */
export function detectStart(pkg: Record<string, unknown>): string | null {
  const scripts = (pkg.scripts ?? {}) as Record<string, string>;
  const deps = { ...((pkg.dependencies ?? {}) as object), ...((pkg.devDependencies ?? {}) as object) } as Record<string, string>;
  const startIsDevServer = /^\s*vite(\s|$)/.test(scripts.start ?? "");
  if (deps.vite && (!scripts.start || startIsDevServer)) return "npx vite preview --host 127.0.0.1 --port $PORT --strictPort";
  if (scripts.start) return "npm start";
  return null;
}
