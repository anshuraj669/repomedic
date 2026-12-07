"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { StatusBadge } from "./status-badge";

interface ScheduleRow {
  id: string;
  owner: string;
  repo: string;
  intervalHours: number;
  nextRunAt: string;
  enabled: boolean;
  lastRunId: string | null;
  lastStatus: string | null;
  lastPassed: number;
  lastTotal: number;
}

function every(hours: number) {
  if (hours % 168 === 0) return hours === 168 ? "every week" : `every ${hours / 168} weeks`;
  if (hours % 24 === 0) return hours === 24 ? "every day" : `every ${hours / 24} days`;
  return `every ${hours} h`;
}

function until(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 60_000) return "due now";
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return `in ${Math.round(ms / 60_000)} min`;
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

/** Repositories RepoMedic maintains on a schedule, without anyone starting the runs. */
export function SchedulesList() {
  const [rows, setRows] = useState<ScheduleRow[] | null>(null);
  const [adminKey, setAdminKey] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetch("/api/schedules")
        .then((r) => (r.ok ? r.json() : []))
        .then(setRows)
        .catch(() => setRows([])),
    [],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAdminKey(new URLSearchParams(window.location.search).get("admin"));
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (!rows || rows.length === 0) return null;

  async function act(id: string, method: "PATCH" | "DELETE", body?: object) {
    if (method === "DELETE" && !window.confirm("Delete this schedule? Runs it already started are kept.")) return;
    await fetch(`/api/schedules/${id}`, {
      method,
      headers: { "content-type": "application/json", "x-repomedic-admin": adminKey ?? "" },
      body: body ? JSON.stringify(body) : undefined,
    });
    void load();
  }

  return (
    <section aria-labelledby="schedules-heading" className="space-y-4">
      <div>
        <h2 id="schedules-heading" className="text-lg font-semibold">Runs on its own</h2>
        <p className="text-sm text-zinc-400">Repositories RepoMedic maintains on a schedule. Each run is verified the same way.</p>
      </div>
      <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0">
              <span className="block truncate font-mono text-sm">
                {s.owner}/{s.repo}
              </span>
              <span className="text-xs text-zinc-400">
                {every(s.intervalHours)} · {s.enabled ? `next run ${until(s.nextRunAt)}` : "paused"}
                {s.lastRunId && s.lastTotal > 0 && ` · last run ${s.lastPassed}/${s.lastTotal} verified`}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {s.lastRunId && s.lastStatus && (
                <Link href={`/runs/${s.lastRunId}`} className="rounded-full hover:opacity-80" aria-label={`Last run: ${s.lastStatus}`}>
                  <StatusBadge status={s.lastStatus} />
                </Link>
              )}
              {adminKey && (
                <>
                  <button
                    type="button"
                    onClick={() => act(s.id, "PATCH", { enabled: !s.enabled })}
                    className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs hover:border-zinc-500"
                  >
                    {s.enabled ? "Pause" : "Resume"}
                  </button>
                  <button
                    type="button"
                    onClick={() => act(s.id, "DELETE")}
                    className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs hover:border-rose-400 hover:text-rose-200"
                  >
                    Delete
                  </button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
