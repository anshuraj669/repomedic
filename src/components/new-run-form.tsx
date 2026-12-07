"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { looksLikeRepo } from "@/lib/format";

const DEMO_REPO = process.env.NEXT_PUBLIC_DEMO_REPO ?? "";

export function NewRunForm({ publicPrs = true }: { publicPrs?: boolean }) {
  const router = useRouter();
  // The owner can lift the public-demo limits by opening the page with ?admin=<ADMIN_TOKEN>.
  const [adminKey, setAdminKey] = useState<string | null>(null);
  useEffect(() => {
    // Read after mount: the URL isn't available during server rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAdminKey(new URLSearchParams(window.location.search).get("admin"));
  }, []);
  const prsLocked = !publicPrs && !adminKey;
  const [repoUrl, setRepoUrl] = useState(DEMO_REPO);
  const [agents, setAgents] = useState({ deps: true, a11y: true, docs: true });
  const [maxUpgrades, setMaxUpgrades] = useState(2);
  const [openPullRequests, setOpenPullRequests] = useState(true);
  const [repeatHours, setRepeatHours] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);

  const urlInvalid = repoUrl.trim() !== "" && !looksLikeRepo(repoUrl);
  const noAgents = !agents.deps && !agents.a11y && !agents.docs;
  const showUrlError = touched && urlInvalid;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (urlInvalid || noAgents) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json", ...(adminKey ? { "x-repomedic-admin": adminKey } : {}) },
        body: JSON.stringify({ repoUrl, options: { agents, maxUpgrades, openPullRequests: openPullRequests && !prsLocked } }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not start the run");
      if (repeatHours && adminKey) {
        // This run happens now; the schedule takes over from the next interval.
        const sched = await fetch("/api/schedules", {
          method: "POST",
          headers: { "content-type": "application/json", "x-repomedic-admin": adminKey },
          body: JSON.stringify({
            repoUrl,
            intervalHours: repeatHours,
            startAt: new Date(Date.now() + repeatHours * 3_600_000).toISOString(),
            options: { agents, maxUpgrades, openPullRequests },
          }),
        });
        if (!sched.ok) throw new Error((await sched.json().catch(() => ({}))).error ?? "The run started, but the schedule could not be saved");
      }
      router.push(`/runs/${body.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  const toggle = (k: keyof typeof agents) => setAgents((a) => ({ ...a, [k]: !a[k] }));

  return (
    <form onSubmit={submit} className="space-y-5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 shadow-xl" aria-labelledby="new-run-heading">
      <h2 id="new-run-heading" className="scroll-mt-6 text-lg font-semibold">Start a maintenance run</h2>
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="repo" className="block text-sm font-medium text-zinc-200">GitHub repository</label>
          {DEMO_REPO && repoUrl.trim() !== DEMO_REPO && (
            <button
              type="button"
              onClick={() => {
                setRepoUrl(DEMO_REPO);
                setTouched(false);
              }}
              className="text-xs text-emerald-300 underline-offset-4 hover:underline"
            >
              Use the demo repo
            </button>
          )}
        </div>
        <input
          id="repo"
          required
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="https://github.com/owner/repo"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={showUrlError || undefined}
          className={`w-full rounded-lg border bg-zinc-950 px-3 py-2.5 font-mono text-sm placeholder:text-zinc-500 focus:border-emerald-400 ${showUrlError ? "border-rose-400" : "border-zinc-700"}`}
          aria-describedby={showUrlError ? "repo-error repo-help" : "repo-help"}
        />
        {showUrlError && (
          <p id="repo-error" className="text-xs text-rose-300">
            Enter a GitHub URL like https://github.com/owner/repo, or owner/repo.
          </p>
        )}
        <p id="repo-help" className="text-xs text-zinc-400">An npm project. Optional <code className="font-mono">.repomedic.json</code> sets build, test, start commands and routes to audit.</p>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-zinc-200">Agents</legend>
        {([
          ["deps", "Dependency upgrades", "Reads release notes, bumps, adapts your code"],
          ["a11y", "Accessibility fixes", "axe-core audit of the running app, WCAG 2.2 AA"],
          ["docs", "Docs sync", "Finds docs that contradict the code and fixes them"],
        ] as const).map(([k, label, hint]) => (
          <label
            key={k}
            className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${agents[k] ? "border-emerald-400/40 bg-emerald-400/5" : "border-zinc-800 hover:border-zinc-700"}`}
          >
            <input type="checkbox" checked={agents[k]} onChange={() => toggle(k)} className="mt-1 h-4 w-4 accent-emerald-400" />
            <span>
              <span className="block text-sm font-medium">{label}</span>
              <span className="block text-xs text-zinc-400">{hint}</span>
            </span>
          </label>
        ))}
        {noAgents && <p className="text-xs text-amber-300">Turn on at least one agent.</p>}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <label htmlFor="max" className="block text-sm font-medium text-zinc-200">Max upgrades</label>
          <select
            id="max"
            value={maxUpgrades}
            onChange={(e) => setMaxUpgrades(Number(e.target.value))}
            disabled={!agents.deps}
            aria-describedby="max-help"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm disabled:opacity-50"
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <p id="max-help" className="text-xs text-zinc-500">
            {agents.deps ? "Each upgrade is verified on its own branch." : "Only used by dependency upgrades."}
          </p>
        </div>
        <div className="space-y-2">
          <span className="block text-sm font-medium text-zinc-200" aria-hidden>Output</span>
          <label
            className={`flex items-start gap-2 rounded-lg border border-zinc-800 px-3 py-2 text-sm ${prsLocked ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:border-zinc-700"}`}
          >
            <input
              type="checkbox"
              checked={openPullRequests && !prsLocked}
              disabled={prsLocked}
              onChange={(e) => setOpenPullRequests(e.target.checked)}
              aria-describedby="pr-help"
              className="mt-0.5 h-4 w-4 accent-emerald-400"
            />
            <span>
              Open pull requests
              <span id="pr-help" className="block text-xs text-zinc-500">
                {prsLocked
                  ? "Off on this public demo. Diffs and Evidence Reports still appear here."
                  : "Verified changes only. Off: results stay on this page."}
              </span>
            </span>
          </label>
        </div>
      </div>

      {adminKey && (
        <div className="space-y-2">
          <label htmlFor="repeat" className="block text-sm font-medium text-zinc-200">Repeat</label>
          <select
            id="repeat"
            value={repeatHours}
            onChange={(e) => setRepeatHours(Number(e.target.value))}
            aria-describedby="repeat-help"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          >
            <option value={0}>Run once</option>
            <option value={24}>Every day</option>
            <option value={168}>Every week</option>
          </select>
          <p id="repeat-help" className="text-xs text-zinc-500">Runs now, then on its own at this interval. Owner only.</p>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}</p>
      )}

      <button
        type="submit"
        disabled={submitting || noAgents}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-400 px-4 py-2.5 font-semibold text-zinc-950 hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {submitting && <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-950/30 border-t-zinc-950" />}
        {submitting ? "Starting…" : "Run RepoMedic"}
      </button>
      <p className="text-center text-xs text-zinc-500">A typical run takes about 5 minutes. You can watch it live.</p>
    </form>
  );
}
