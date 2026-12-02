/** Number of docs findings proven by deterministic checks (the reproducible part of the docs metric). */
export function provable(findings: { source: string }[] | undefined): number {
  return (findings ?? []).filter((f) => f.source === "check").length;
}
