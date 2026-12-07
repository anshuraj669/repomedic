import { NewRunForm } from "@/components/new-run-form";
import { RecentRuns } from "@/components/recent-runs";
import { FeaturedRun } from "@/components/featured-run";
import { SchedulesList } from "@/components/schedules-list";
import { publicPrsAllowed } from "@/lib/env";

// Reads the database (featured run) and runtime settings on each request.
export const dynamic = "force-dynamic";

const STEPS = [
  { n: "1", title: "Measure", body: "Clone, install, then measure the build, tests, an axe-core audit of the served app, and docs drift." },
  { n: "2", title: "Plan", body: "Read release notes, trace every usage in your code, group WCAG violations by root cause, rank by risk." },
  { n: "3", title: "Patch", body: "Specialist Claude agents edit the repo with confined tools: read, search, edit, run your checks." },
  { n: "4", title: "Prove", body: "Re-measure everything. Any regression rejects the patch and feeds a repair loop. Docs follow the code." },
];

export default function Home() {
  return (
    <div className="space-y-16">
      <section className="grid gap-10 lg:grid-cols-[1.1fr_1fr] lg:items-start">
        <div className="space-y-6">
          <p className="inline-flex rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs font-medium text-emerald-300">
            Dependencies · Accessibility · Docs
          </p>
          <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
            Maintenance agents that <span className="text-emerald-400">prove</span> every change.
          </h1>
          <p className="max-w-xl text-lg text-zinc-300">
            RepoMedic upgrades dependencies, fixes accessibility violations and keeps your docs in sync, then checks
            each change against all three. Every pull request ships with an Evidence Report measured by actually
            running your build, tests and an accessibility audit.
          </p>
          <ol className="grid gap-3 sm:grid-cols-2">
            {STEPS.map((s) => (
              <li key={s.n} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <p className="text-sm font-semibold">
                  <span className="mr-2 font-mono text-emerald-400">{s.n}</span>
                  {s.title}
                </p>
                <p className="mt-1 text-sm text-zinc-400">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
        <NewRunForm publicPrs={publicPrsAllowed()} />
      </section>
      <FeaturedRun />
      <SchedulesList />
      <RecentRuns />
    </div>
  );
}
