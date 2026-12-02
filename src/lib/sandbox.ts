import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import type { CommandCheck } from "@/lib/types";

/**
 * Runs untrusted repository commands (install/build/test/start).
 *
 * Hardening applied here: a minimal environment with no host secrets (API keys,
 * DB URL, GitHub token never reach the child), a wall-clock timeout that kills
 * the whole process group, and capped output capture. Deploy the worker in its
 * own container so filesystem and network are isolated from the web tier.
 */

const MAX_CAPTURE = 200_000;

export function sandboxEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    LANG: "C.UTF-8",
    CI: "true",
    NODE_ENV: "development",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    ...extra,
  };
}

export interface ExecResult {
  exitCode: number | null;
  output: string;
  durationMs: number;
  timedOut: boolean;
}

export function exec(
  command: string,
  cwd: string,
  opts: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn("bash", ["-lc", command], {
      cwd,
      env: sandboxEnv(opts.env),
      detached: true, // own process group so we can kill everything it spawned
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > MAX_CAPTURE) output = output.slice(-MAX_CAPTURE);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? null : code,
        output: timedOut ? `${output}\n[repomedic] timed out after ${timeoutMs / 1000}s` : output,
        durationMs: Date.now() - started,
        timedOut,
      });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: null, output: String(err), durationMs: Date.now() - started, timedOut: false });
    });
  });
}

export function killGroup(child: ChildProcess) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

export function tail(text: string, lines = 60): string {
  const all = text.trimEnd().split("\n");
  return all.slice(-lines).join("\n");
}

/** Pulls pass/fail counts out of common runners (vitest, jest, node:test, mocha). */
export function parseTestCounts(output: string): { passed: number; failed: number } | undefined {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const vitest = clean.match(/Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed/);
  if (vitest) return { failed: Number(vitest[1] ?? 0), passed: Number(vitest[2]) };
  const jest = clean.match(/Tests:\s+(?:(\d+)\s+failed,\s*)?(?:\d+\s+skipped,\s*)?(\d+)\s+passed/);
  if (jest) return { failed: Number(jest[1] ?? 0), passed: Number(jest[2]) };
  const nodeTest = clean.match(/# pass (\d+)[\s\S]*?# fail (\d+)/);
  if (nodeTest) return { passed: Number(nodeTest[1]), failed: Number(nodeTest[2]) };
  const mocha = clean.match(/(\d+) passing/);
  if (mocha) return { passed: Number(mocha[1]), failed: Number(clean.match(/(\d+) failing/)?.[1] ?? 0) };
  return undefined;
}

export async function runCheck(
  command: string | null | undefined,
  cwd: string,
  timeoutMs: number,
  label: string,
): Promise<CommandCheck> {
  if (!command) {
    return { ok: true, skipped: `no ${label} command`, command: "", durationMs: 0, exitCode: null, outputTail: "" };
  }
  const r = await exec(command, cwd, { timeoutMs });
  return {
    ok: r.exitCode === 0,
    command,
    durationMs: r.durationMs,
    exitCode: r.exitCode,
    outputTail: tail(r.output, 80),
    tests: label === "test" ? parseTestCounts(r.output) : undefined,
  };
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
    });
    srv.on("error", reject);
  });
}

/** Starts a long-running server (e.g. `next start`) and waits until it answers HTTP. */
export async function startServer(
  command: string,
  cwd: string,
  port: number,
  timeoutMs = 90_000,
): Promise<{ stop: () => void; url: string; logs: () => string }> {
  const child = spawn("bash", ["-lc", command], {
    cwd,
    env: sandboxEnv({ PORT: String(port), NODE_ENV: "production" }),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const onData = (c: Buffer) => {
    logs = (logs + c.toString("utf8")).slice(-20_000);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode}):\n${tail(logs, 30)}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status < 500) return { stop: () => killGroup(child), url, logs: () => logs };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  killGroup(child);
  throw new Error(`server did not respond on ${url} within ${timeoutMs / 1000}s:\n${tail(logs, 30)}`);
}
