import { describe, expect, it } from "vitest";
import { parseTestCounts, tail } from "@/lib/sandbox";
import { parseRepoUrl } from "@/lib/github";
import { bumpOf } from "@/scanners/deps";

describe("parseTestCounts", () => {
  it("reads vitest summaries", () => {
    expect(parseTestCounts(" Tests  2 failed | 14 passed (16)")).toEqual({ passed: 14, failed: 2 });
    expect(parseTestCounts(" Tests  14 passed (14)")).toEqual({ passed: 14, failed: 0 });
  });
  it("reads jest summaries", () => {
    expect(parseTestCounts("Tests:       1 failed, 1 skipped, 9 passed, 11 total")).toEqual({ passed: 9, failed: 1 });
  });
  it("reads node:test TAP summaries", () => {
    expect(parseTestCounts("# tests 5\n# pass 4\n# fail 1\n")).toEqual({ passed: 4, failed: 1 });
  });
  it("reads mocha summaries", () => {
    expect(parseTestCounts("  12 passing (30ms)\n  2 failing")).toEqual({ passed: 12, failed: 2 });
  });
  it("strips ANSI colour codes", () => {
    expect(parseTestCounts("\x1b[2m Tests \x1b[22m \x1b[32m3 passed\x1b[39m")).toEqual({ passed: 3, failed: 0 });
  });
  it("returns undefined for unknown output", () => {
    expect(parseTestCounts("all good")).toBeUndefined();
  });
});

describe("parseRepoUrl", () => {
  it.each([
    ["https://github.com/acme/shop", { owner: "acme", repo: "shop" }],
    ["https://github.com/acme/shop.git", { owner: "acme", repo: "shop" }],
    ["https://github.com/acme/shop/tree/main/src", { owner: "acme", repo: "shop" }],
    ["acme/shop", { owner: "acme", repo: "shop" }],
  ])("parses %s", (input, expected) => {
    expect(parseRepoUrl(input)).toEqual(expected);
  });
  it("rejects non-GitHub URLs", () => {
    expect(parseRepoUrl("https://gitlab.com/acme/shop")).toBeNull();
    expect(parseRepoUrl("not a url")).toBeNull();
  });
});

describe("bumpOf", () => {
  it("classifies semver jumps", () => {
    expect(bumpOf({ current: "1.2.3", latest: "1.2.9" })).toBe("patch");
    expect(bumpOf({ current: "1.2.3", latest: "1.4.0" })).toBe("minor");
    expect(bumpOf({ current: "1.2.3", latest: "3.0.0" })).toBe("major");
  });
});

describe("tail", () => {
  it("keeps the last N lines", () => {
    expect(tail("a\nb\nc\nd", 2)).toBe("c\nd");
  });
});
