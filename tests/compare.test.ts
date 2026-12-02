import { describe, expect, it } from "vitest";
import { compareSnapshots } from "@/verify/snapshot";
import type { A11yReport, CommandCheck, Snapshot } from "@/lib/types";

const ok = (extra: Partial<CommandCheck> = {}): CommandCheck => ({
  ok: true, command: "npm run build", durationMs: 1000, exitCode: 0, outputTail: "", ...extra,
});
const fail = (extra: Partial<CommandCheck> = {}): CommandCheck => ({ ...ok(), ok: false, exitCode: 1, ...extra });
const a11y = (total: number, byImpact: Record<string, number> = {}): A11yReport => ({
  total, byImpact, rules: [], routes: ["/"],
});
const snap = (s: Partial<Snapshot> = {}): Snapshot => ({ build: ok(), test: ok({ tests: { passed: 10, failed: 0 } }), ...s });

describe("compareSnapshots", () => {
  it("accepts a change that keeps everything green", () => {
    const r = compareSnapshots(snap(), snap());
    expect(r.regressed).toBe(false);
    expect(r.checks.find((c) => c.name === "build")?.status).toBe("pass");
  });

  it("rejects a change that breaks the build", () => {
    const r = compareSnapshots(snap(), snap({ build: fail() }));
    expect(r.regressed).toBe(true);
    expect(r.checks.find((c) => c.name === "build")?.status).toBe("regressed");
  });

  it("rejects new test failures even when the suite already had failures", () => {
    const before = snap({ test: fail({ tests: { passed: 8, failed: 2 } }) });
    const after = snap({ test: fail({ tests: { passed: 7, failed: 3 } }) });
    expect(compareSnapshots(before, after).regressed).toBe(true);
  });

  it("reports fixed tests as improved", () => {
    const before = snap({ test: fail({ tests: { passed: 8, failed: 2 } }) });
    const r = compareSnapshots(before, snap());
    expect(r.checks.find((c) => c.name === "tests")?.status).toBe("improved");
    expect(r.regressed).toBe(false);
  });

  it("rejects a dependency upgrade that introduces accessibility violations", () => {
    const r = compareSnapshots(snap({ a11y: a11y(3, { serious: 3 }) }), snap({ a11y: a11y(5, { serious: 5 }) }));
    expect(r.regressed).toBe(true);
    expect(r.checks.find((c) => c.name === "accessibility")?.detail).toBe("3 → 5 WCAG violations");
  });

  it("rejects trading minor violations for a new critical one", () => {
    const r = compareSnapshots(
      snap({ a11y: a11y(6, { minor: 6 }) }),
      snap({ a11y: a11y(2, { minor: 1, critical: 1 }) }),
    );
    expect(r.regressed).toBe(true);
  });

  it("does not block on docs drift (the docs agent fixes it in the same PR)", () => {
    const r = compareSnapshots(
      snap({ docs: { findings: [] } }),
      snap({ docs: { findings: [{ file: "README.md", section: "x", claim: "a", reality: "b", severity: "high", source: "check" }] } }),
    );
    expect(r.regressed).toBe(false);
    expect(r.checks.find((c) => c.name === "docs")?.status).toBe("regressed");
  });
});
