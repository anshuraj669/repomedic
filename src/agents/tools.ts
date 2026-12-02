import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { exec, tail } from "@/lib/sandbox";
import type { Workspace } from "@/lib/workspace";

const MAX_READ = 60_000;

/**
 * File tools for the patch agent, confined to one workspace. Paths are resolved
 * through Workspace.resolve, which rejects traversal and the .git directory.
 * The agent can read, search, edit and run the repo's own checks; it cannot run
 * arbitrary shell commands.
 */
export function workspaceTools(
  ws: Workspace,
  opts: { checks: Record<string, string>; onEdit?: (path: string) => void; writablePaths?: string[] },
) {
  // The tool runner executes parallel tool calls concurrently. Two edits to the same file in one
  // turn would each read the original and the last write would win, silently dropping changes.
  // Mutations (and checks, which read the tree) therefore run one at a time, in call order.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  const canWrite = (path: string) =>
    !opts.writablePaths || opts.writablePaths.includes(path.replace(/^\.\//, ""))
      ? null
      : `error: this agent may only edit ${opts.writablePaths.join(", ")}`;

  const listFiles = betaZodTool({
    name: "list_files",
    description: "List repository files (git-tracked and untracked, excluding ignored ones), optionally under a directory prefix.",
    inputSchema: z.object({ prefix: z.string().optional().describe("e.g. 'src/components/'") }),
    run: async ({ prefix }) => {
      const files = (await ws.listFiles()).filter((f) => !prefix || f.startsWith(prefix));
      return files.slice(0, 500).join("\n") + (files.length > 500 ? `\n… ${files.length - 500} more` : "");
    },
  });

  const readFile = betaZodTool({
    name: "read_file",
    description: "Read a text file from the repository. Returns the content with 1-based line numbers.",
    inputSchema: z.object({ path: z.string() }),
    run: async ({ path }) => {
      const text = await ws.read(path);
      const numbered = text
        .split("\n")
        .map((l, i) => `${String(i + 1).padStart(4)}| ${l}`)
        .join("\n");
      return numbered.length > MAX_READ ? numbered.slice(0, MAX_READ) + "\n…(truncated)" : numbered;
    },
  });

  const search = betaZodTool({
    name: "search_code",
    description:
      "Search the repository with a regular expression (JavaScript syntax). Returns matching lines as path:line: text. Use it to find usages before editing.",
    inputSchema: z.object({
      pattern: z.string(),
      glob: z.string().optional().describe("Only files whose path contains this substring, e.g. '.tsx'"),
    }),
    run: async ({ pattern, glob }) => {
      let re: RegExp;
      try {
        re = new RegExp(pattern);
      } catch (e) {
        return `invalid regex: ${(e as Error).message}`;
      }
      const files = (await ws.listFiles()).filter((f) => !glob || f.includes(glob));
      const out: string[] = [];
      for (const f of files) {
        if (/\.(png|jpe?g|gif|ico|woff2?|lock)$|package-lock\.json$/.test(f)) continue;
        const text = await ws.read(f).catch(() => "");
        text.split("\n").forEach((line, i) => {
          if (out.length < 200 && re.test(line)) out.push(`${f}:${i + 1}: ${line.trim().slice(0, 240)}`);
        });
      }
      return out.length ? out.join("\n") : "no matches";
    },
  });

  const editFile = betaZodTool({
    name: "edit_file",
    description:
      "Replace one exact occurrence of old_text with new_text in a file. old_text must match exactly once (include surrounding lines to make it unique). Do not include line-number prefixes from read_file.",
    inputSchema: z.object({ path: z.string(), old_text: z.string().min(1), new_text: z.string() }),
    run: ({ path, old_text, new_text }) =>
      serial(async () => {
        const denied = canWrite(path);
        if (denied) return denied;
        const text = await ws.read(path);
        const count = text.split(old_text).length - 1;
        if (count === 0) return `error: old_text not found in ${path}. Re-read the file and copy the text exactly.`;
        if (count > 1) return `error: old_text occurs ${count} times in ${path}; include more context to make it unique.`;
        await ws.write(path, text.replace(old_text, () => new_text));
        opts.onEdit?.(path);
        return `edited ${path}`;
      }),
  });

  const writeFile = betaZodTool({
    name: "write_file",
    description: "Create a new file or fully overwrite a small file. Prefer edit_file for existing files.",
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    run: ({ path, content }) =>
      serial(async () => {
        const denied = canWrite(path);
        if (denied) return denied;
        await ws.write(path, content);
        opts.onEdit?.(path);
        return `wrote ${path} (${content.length} chars)`;
      }),
  });

  const checkNames = Object.keys(opts.checks);
  const runCheckTool = betaZodTool({
    name: "run_check",
    description: `Run one of the repository's own checks and get the last lines of output. Available: ${checkNames.join(", ") || "none"}.`,
    inputSchema: z.object({ check: z.string().describe(checkNames.join(" | ")) }),
    run: ({ check }) =>
      serial(async () => {
        const cmd = opts.checks[check];
        if (!cmd) return `unknown check "${check}". Available: ${checkNames.join(", ")}`;
        const r = await exec(cmd, ws.dir, { timeoutMs: 6 * 60_000 });
        return `exit code ${r.exitCode}\n${tail(r.output, 70)}`;
      }),
  });

  return [listFiles, readFile, search, editFile, writeFile, ...(checkNames.length ? [runCheckTool] : [])];
}
