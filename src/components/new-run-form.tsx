"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const DEMO_REPO = process.env.NEXT_PUBLIC_DEMO_REPO ?? "";

export function NewRunForm() {
  const router = useRouter();
  const [repoUrl, setRepoUrl] = useState(DEMO_REPO);
  const [agents, setAgents] = useState({ deps: true, a11y: true, docs: true });
  const [maxUpgrades, setMaxUpgrades] = useState(2);
  const [openPullRequests, setOpenPullRequests] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoUrl, options: { agents, maxUpgrades, openPullRequests } }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not start the run");
      router.push(`/runs/${body.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  const toggle = (k: keyof typeof agents) => setAgents((a) => ({ ...a, [k]: !a[k] }));

  return (
    <form onSubmit={submit} className="space-y-5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 shadow-xl" aria-labelledby="new-run-heading">
      <h2 id="new-run-heading" className="text-lg font-semibold">Start a maintenance run</h2>
      <div className="space-y-2">
        <label htmlFor="repo" className="block text-sm font-medium text-zinc-200">GitHub repository</label>
        <input
          id="repo"
          required
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          placeholder="https://github.com/owner/repo"
          className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-sm placeholder:text-zinc-500 focus:border-emerald-400"
          aria-describedby="repo-help"
        />
        <p id="repo-help" className="text-xs text-zinc-400">An npm project. Optional <code className="font-mono">.repomedic.json</code> sets build, test, start commands and routes to audit.</p>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-zinc-200">Agents</legend>
        {([
          ["deps", "Dependency upgrades", "Reads release notes, bumps, adapts your code"],
          ["a11y", "Accessibility fixes", "axe-core audit of the running app, WCAG 2.2 AA"],
          ["docs", "Docs sync", "Finds docs that contradict the code and fixes them"],
        ] as const).map(([k, label, hint]) => (
          <label key={k} className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-800 p-3 hover:border-zinc-700">
            <input type="checkbox" checked={agents[k]} onChange={() => toggle(k)} className="mt-1 h-4 w-4 accent-emerald-400" />
            <span>
              <span className="block text-sm font-medium">{label}</span>
              <span className="block text-xs text-zinc-400">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="max" className="block text-sm font-medium text-zinc-200">Max upgrades</label>
          <select
            id="max"
            value={maxUpgrades}
            onChange={(e) => setMaxUpgrades(Number(e.target.value))}
            disabled={!agents.deps}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm disabled:opacity-50"
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </div>
        <label className="flex cursor-pointer items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={openPullRequests} onChange={(e) => setOpenPullRequests(e.target.checked)} className="h-4 w-4 accent-emerald-400" />
          Open pull requests
        </label>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}</p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-lg bg-emerald-400 px-4 py-2.5 font-semibold text-zinc-950 hover:bg-emerald-300 disabled:opacity-60"
      >
        {submitting ? "Starting…" : "Run RepoMedic"}
      </button>
    </form>
  );
}
