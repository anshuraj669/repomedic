# RepoMedic

**Maintenance agents that prove every change.**

RepoMedic is a team of Claude-powered agents that maintains a repository on its own. It upgrades dependencies, fixes accessibility (WCAG) violations, and keeps documentation in sync with the code. Then it **checks every change against all three**: a dependency upgrade gets re-audited for accessibility regressions, and the docs agent updates any documentation the change made wrong. Each pull request comes with an **Evidence Report**. Every number in it was measured by running the branch's build and tests and an axe-core audit of the served app. None of it is estimated by the model.

**Live demo:** https://repomedic-production.up.railway.app · **Demo target repo:** [repomedic-demo-shop](https://github.com/anshuraj669/repomedic-demo-shop)

> Built for the Zyrelyx Global AI Hackathon (December 2026).

## Why

Tools that point out problems already exist: Dependabot opens version bumps, axe lists violations, linters flag docs. Teams ignore them because **nobody trusts an unverified change**. Tools that fix problems usually cover one area each. An upgrade that fixes a vulnerability can quietly break a screen reader flow or leave the README wrong. RepoMedic treats maintenance as one loop: *measure → plan → patch → re-measure everything → repair or reject*.

## How it works

```
                    ┌────────────────────────────── web (Next.js) ──────────────────────────────┐
  Browser  ───────► │  POST /api/runs ─► runs table (status=queued)     GET /api/runs/:id/events │
                    └───────────────────────────────────────┬───────────────────────────────────┘
                                                            │ Postgres (runs · tasks · events)
                    ┌──────────────────────────── worker ───┴───────────────────────────────────┐
                    │ claim run (UPDATE … FOR UPDATE SKIP LOCKED) · heartbeat · stale-run reaper │
                    │                                                                            │
                    │  1. Clone + install          (git, npm in a scrubbed-env sandbox)          │
                    │  2. Baseline snapshot        build · tests · axe-core audit · docs drift   │
                    │  3. Plan                                                                   │
                    │     deps-agent  npm outdated/audit → release notes → usage trace → risk    │
                    │     a11y-agent  violations → root-cause groups → source files              │
                    │     docs-agent  deterministic + semantic drift findings                    │
                    │  4. For each task, on its own branch:                                      │
                    │     patch (Claude tool runner: list/read/search/edit/run_check)            │
                    │       └► verify: re-run the full snapshot, compare with the baseline       │
                    │            regression or goal not met → feed failure back → repair (≤3)    │
                    │     cross-check: docs drift caused by this change → docs-agent fixes it    │
                    │  5. Evidence Report → commit → push → pull request                         │
                    └────────────────────────────────────────────────────────────────────────────┘
```

### Design decisions

- **My code orchestrates; the model does the work.** The pipeline order, the retry limits, and the verification rules all live in TypeScript. Claude does what needs judgment: reading release notes, tracing impact, writing patches, writing alt text. The model never decides whether its own work passed.
- **Verification can't be argued with.** `compareSnapshots` (`src/verify/snapshot.ts`) rejects a change if the build or tests regress, if the WCAG violation count goes up, or if critical or serious violations increase. It also checks a goal for each task type: the new version is actually installed, violations went down, or stale doc statements went down. A rejected attempt goes back to the agent with the failing output. After 3 rejected attempts the task fails and no PR is opened.
- **Docs drift is checked two ways.** Deterministic checks find claims that are provably wrong: `npm run` scripts that don't exist, file paths that don't exist, environment variables no code reads, and major versions that contradict `package.json`. A semantic check with Claude handles renamed APIs and changed defaults, and it must cite the code that proves each finding.
- **Structured outputs everywhere.** Planning calls return Zod-validated JSON (`output_config.format`). Agent edits go through tools that are schema-validated and confined to the repository (no `..`, no `.git`). The docs agent can only write the doc files it was given.
- **Failure handling.** SDK retries with backoff cover 429 and 5xx errors. Server-side refusal fallback is enabled. A spending limit for each run is enforced between calls and between agent turns. Typed error messages explain failures. Runs can be cancelled between steps. A worker that dies is detected by a stale heartbeat, and its run is marked failed rather than left running forever.
- **Sandbox.** Repository commands run with a minimal environment: no API keys, no database URL, no GitHub token. They have wall-clock timeouts that kill the whole process group, and captured output is capped. In Docker they run as an unprivileged user. The token is only used in git remote URLs and is redacted from every log line.

## Using it

1. Enter a GitHub repository URL (npm projects) and choose which agents to run.
2. Watch the baseline get measured, the plan form, and each agent work in the live activity feed.
3. Each verified task shows its Evidence Report and diff, and opens a PR if the token can push to the repository.

Optional `.repomedic.json` at the target repo root:

```json
{
  "install": "npm ci",
  "build": "npm run build",
  "test": "npm test",
  "start": "npx vite preview --host 127.0.0.1 --port $PORT --strictPort",
  "routes": ["/", "/checkout"],
  "docs": ["README.md", "docs/setup.md"]
}
```

Anything you leave out is detected from `package.json`. `start` must serve the built app on `$PORT`; the accessibility audit needs it.

## Running locally

Requirements: Node 22+, Docker (for Postgres), an Anthropic API key, and a GitHub token with `repo` scope (needed for PRs).

```bash
cp .env.example .env.local          # fill in ANTHROPIC_API_KEY and GITHUB_TOKEN
docker run -d --name repomedic-pg -e POSTGRES_USER=repomedic -e POSTGRES_PASSWORD=repomedic \
  -e POSTGRES_DB=repomedic -p 54329:5432 postgres:17-alpine
npm install
npx playwright-core install chromium
npm run worker                       # applies migrations, then polls for runs
npm run dev                          # http://localhost:3000
```

Tests: `npm test` (unit tests for verification rules, output parsing, docs drift detection and path confinement).

## Deploying

The `Dockerfile` builds a single image based on Playwright's (it includes Chromium). `ROLE=all` runs the web app and the worker in one container; `ROLE=web` and `ROLE=worker` split them. Set `DATABASE_URL`, `ANTHROPIC_API_KEY` and `GITHUB_TOKEN`, plus `ALLOWED_OWNERS` to limit a public deployment to your own repositories. The worker applies migrations when it starts.

## Limitations (honest list)

- npm projects only (no pnpm, yarn, Python or monorepo workspaces yet).
- The accessibility audit covers what axe-core can detect automatically, roughly 30–50% of WCAG issues. It does not replace testing with real users of assistive technology.
- Repository code runs inside the worker container. A multi-tenant service would run each job in its own microVM or container (e.g. Firecracker) with network egress limited to the package registry.
- The semantic docs check is model-assessed. It is labeled that way, and it never blocks a change on its own.

## Third-party components and credits

Built with open-source software and public APIs, used under their licenses:

- [Claude](https://www.anthropic.com/) via the [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript): `claude-opus-5-5`, tool runner, structured outputs
- [Next.js](https://nextjs.org/), [React](https://react.dev/), [Tailwind CSS](https://tailwindcss.com/) (scaffolded with `create-next-app`)
- [Drizzle ORM](https://orm.drizzle.team/) + [postgres.js](https://github.com/porsager/postgres) on PostgreSQL
- [axe-core](https://github.com/dequelabs/axe-core) and [@axe-core/playwright](https://github.com/dequelabs/axe-core-npm) by Deque, [Playwright](https://playwright.dev/)
- [Octokit](https://github.com/octokit/rest.js), [Zod](https://zod.dev/), [semver](https://github.com/npm/node-semver), [Vitest](https://vitest.dev/), [tsx](https://github.com/privatenumber/tsx)
- Release notes from the GitHub Releases API and package metadata from the npm registry

All application code, prompts and agent logic in this repository were written during the hackathon.

## License

MIT
