import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Workspace } from "@/lib/workspace";
import { workspaceTools } from "@/agents/tools";

let dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "repomedic-tools-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await fs.writeFile(path.join(dir, "README.md"), "alpha\nbeta\ngamma\ndelta\n");
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

function tool(name: string, opts: Parameters<typeof workspaceTools>[1] = { checks: {} }) {
  const t = workspaceTools(new Workspace(dir, "a", "b"), opts).find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t as unknown as { run: (input: Record<string, string>) => Promise<string> };
}

describe("edit_file", () => {
  it("applies parallel edits to the same file without losing any (regression)", async () => {
    const edit = tool("edit_file");
    // The tool runner fires parallel tool calls concurrently; all four must land.
    const results = await Promise.all([
      edit.run({ path: "README.md", old_text: "alpha", new_text: "ALPHA" }),
      edit.run({ path: "README.md", old_text: "beta", new_text: "BETA" }),
      edit.run({ path: "README.md", old_text: "gamma", new_text: "GAMMA" }),
      edit.run({ path: "README.md", old_text: "delta", new_text: "DELTA" }),
    ]);
    expect(results.every((r) => r.startsWith("edited"))).toBe(true);
    expect(await fs.readFile(path.join(dir, "README.md"), "utf8")).toBe("ALPHA\nBETA\nGAMMA\nDELTA\n");
  });

  it("refuses ambiguous and missing matches", async () => {
    await fs.writeFile(path.join(dir, "x.txt"), "a a");
    const edit = tool("edit_file");
    expect(await edit.run({ path: "x.txt", old_text: "a", new_text: "b" })).toMatch(/occurs 2 times/);
    expect(await edit.run({ path: "x.txt", old_text: "zzz", new_text: "b" })).toMatch(/not found/);
  });

  it("enforces writable paths for the docs agent", async () => {
    const edit = tool("edit_file", { checks: {}, writablePaths: ["README.md"] });
    expect(await edit.run({ path: "x.txt", old_text: "a a", new_text: "b" })).toMatch(/may only edit/);
  });

  it("rejects paths outside the repository", async () => {
    const read = tool("read_file");
    await expect(read.run({ path: "../../etc/passwd" })).rejects.toThrow(/escapes/);
  });
});
