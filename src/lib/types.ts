// Shared domain types. Stored as JSON in Postgres and rendered by the UI.

export interface RunOptions {
  agents: { deps: boolean; a11y: boolean; docs: boolean };
  /** Max dependency upgrades to attempt in one run. */
  maxUpgrades: number;
  /** Push branches and open PRs (requires GITHUB_TOKEN with write access to the repo). */
  openPullRequests: boolean;
}

/** Optional `.repomedic.json` at the repo root; anything missing is auto-detected. */
export interface RepoConfig {
  install?: string;
  build?: string | null;
  test?: string | null;
  start?: string | null;
  port?: number;
  routes?: string[];
  docs?: string[];
}

export interface CommandCheck {
  ok: boolean;
  skipped?: string;
  command: string;
  durationMs: number;
  exitCode: number | null;
  outputTail: string;
  tests?: { passed: number; failed: number };
}

export interface A11yRuleHit {
  id: string;
  impact: "minor" | "moderate" | "serious" | "critical" | "unknown";
  help: string;
  helpUrl: string;
  count: number;
  targets: string[];
  route: string;
}

export interface A11yReport {
  skipped?: string;
  total: number;
  byImpact: Record<string, number>;
  rules: A11yRuleHit[];
  routes: string[];
  screenshots?: Record<string, string>; // route -> data URL (png)
}

export interface DocsFinding {
  file: string;
  section: string;
  claim: string;
  reality: string;
  severity: "low" | "medium" | "high";
  /** "check": proven by a deterministic rule (counted in evidence). "model": found by Claude's review (shown, not counted). */
  source: "check" | "model";
}

export interface DocsReport {
  skipped?: string;
  findings: DocsFinding[];
}

export interface OutdatedDep {
  name: string;
  current: string;
  wanted: string;
  latest: string;
  type: "dependencies" | "devDependencies";
  vulnerabilities: { id: string; severity: string; title: string }[];
}

export interface Snapshot {
  build: CommandCheck;
  test: CommandCheck;
  a11y?: A11yReport;
  docs?: DocsReport;
}

export interface Baseline extends Snapshot {
  outdated: OutdatedDep[];
  config: RepoConfig;
  packageManager: "npm";
}

export interface BreakingChange {
  summary: string;
  affectedApis: string[];
  migration: string;
  sourceUrl: string | null;
}

export interface DepsPlan {
  kind: "deps";
  package: string;
  from: string;
  to: string;
  bump: "patch" | "minor" | "major";
  vulnerabilities: OutdatedDep["vulnerabilities"];
  breakingChanges: BreakingChange[];
  impactedFiles: { path: string; reason: string }[];
  rationale: string;
}

export interface A11yGroup {
  rootCause: string;
  ruleIds: string[];
  impact: A11yRuleHit["impact"];
  count: number;
  likelyFiles: string[];
  fixStrategy: string;
}

export interface A11yPlan {
  kind: "a11y";
  groups: A11yGroup[];
}

export interface DocsPlan {
  kind: "docs";
  findings: DocsFinding[];
}

export type TaskPlan = DepsPlan | A11yPlan | DocsPlan;

export type CheckStatus = "pass" | "fail" | "improved" | "regressed" | "unchanged" | "skipped";

export interface CrossCheck {
  name: "build" | "tests" | "accessibility" | "docs";
  status: CheckStatus;
  detail: string;
}

export interface Attempt {
  n: number;
  ok: boolean;
  failure?: string;
  filesChanged: string[];
}

export interface Evidence {
  before: Snapshot;
  after: Snapshot;
  crossChecks: CrossCheck[];
  verdict: "verified" | "rejected";
  attempts: Attempt[];
  docsUpdated: string[];
  filesChanged: string[];
  summary: string;
}
