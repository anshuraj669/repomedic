"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { StatusBadge } from "./status-badge";

interface RunRow {
  id: string;
  owner: string;
  repo: string;
  status: string;
  phase: string;
  costUsd: number;
  createdAt: string;
  passed: number;
  total: number;
}

export function RecentRuns() {
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/runs")
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((rows) => alive && setRuns(rows))
        .catch(() => alive && setError(true));
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  return (
    <section aria-labelledby="recent-heading" className="space-y-4">
      <h2 id="recent-heading" className="text-lg font-semibold">Recent runs</h2>
      {error && !runs && <p className="text-sm text-zinc-400">Could not load runs.</p>}
      {runs && runs.length === 0 && <p className="text-sm text-zinc-400">No runs yet. Start one above.</p>}
      {runs && runs.length > 0 && (
        <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800">
          {runs.map((r) => (
            <li key={r.id}>
              <Link href={`/runs/${r.id}`} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-zinc-900">
                <span className="min-w-0">
                  <span className="block truncate font-mono text-sm">{r.owner}/{r.repo}</span>
                  <span className="block text-xs text-zinc-400">
                    {new Date(r.createdAt).toLocaleString()} · {r.passed}/{r.total} tasks verified · ${r.costUsd.toFixed(2)}
                  </span>
                </span>
                <StatusBadge status={r.status} label={r.status === "running" ? r.phase : undefined} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
