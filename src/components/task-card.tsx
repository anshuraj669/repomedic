"use client";

import { useState } from "react";
import type { CrossCheck } from "@/lib/types";
import type { TaskJson } from "./run-view";
import { StatusBadge } from "./status-badge";
import { DiffView } from "./diff-view";

const CHECK_TONE: Record<CrossCheck["status"], string> = {
  pass: "text-emerald-300",
  improved: "text-emerald-300",
  unchanged: "text-zinc-300",
  regressed: "text-rose-300",
  fail: "text-amber-300",
  skipped: "text-zinc-500",
};

const KIND_LABEL = { deps: "Dependency", a11y: "Accessibility", docs: "Docs" } as const;

export function TaskCard({ task }: { task: TaskJson }) {
  const [open, setOpen] = useState(false);
  const ev = task.evidence;
  const plan = task.plan;
  const panelId = `task-${task.id}`;

  return (
    <article className="rounded-xl border border-zinc-800 bg-zinc-900/60">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs uppercase tracking-wide text-zinc-400">
            {KIND_LABEL[task.kind]} · risk {task.risk}
            {task.attempts > 1 && ` · ${task.attempts} attempts`}
          </p>
          <h3 className="font-medium">{task.title}</h3>
          {task.error && <p className="text-sm text-rose-300">{task.error}</p>}
        </div>
        <div className="flex items-center gap-2">
          {task.prUrl && (
            <a href={task.prUrl} className="rounded-lg bg-emerald-400 px-3 py-1 text-xs font-semibold text-zinc-950 hover:bg-emerald-300">
              View PR
            </a>
          )}
          <StatusBadge status={task.status} label={task.status === "passed" ? "verified" : undefined} />
        </div>
      </div>

      {ev && (
        <div className="border-t border-zinc-800 px-4 py-3">
          <h4 className="sr-only">Evidence report</h4>
          <ul className="grid gap-2 sm:grid-cols-2">
            {ev.crossChecks.map((c) => (
              <li key={c.name} className="rounded-lg bg-zinc-950/60 px-3 py-2">
                <p className="flex items-center justify-between text-xs">
                  <span className="capitalize text-zinc-400">{c.name}</span>
                  <span className={`font-medium ${CHECK_TONE[c.status]}`}>{c.status}</span>
                </p>
                <p className="mt-0.5 font-mono text-sm text-zinc-200">{c.detail}</p>
              </li>
            ))}
          </ul>
          {ev.docsUpdated.length > 0 && (
            <p className="mt-2 text-xs text-zinc-400">
              Docs kept in sync: {ev.docsUpdated.map((d) => <code key={d} className="mr-1 font-mono text-zinc-200">{d}</code>)}
            </p>
          )}
        </div>
      )}

      <div className="border-t border-zinc-800">
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          className="w-full px-4 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900"
        >
          {open ? "Hide details" : "Show plan, attempts and diff"}
        </button>
        {open && (
          <div id={panelId} className="space-y-4 px-4 pb-4 text-sm">
            {plan.kind === "deps" && (
              <section className="space-y-2">
                <h4 className="font-medium">Upgrade analysis</h4>
                <p className="text-zinc-300">{plan.rationale}</p>
                {plan.vulnerabilities.length > 0 && (
                  <p className="text-amber-200">Fixes: {plan.vulnerabilities.map((v) => `${v.severity} – ${v.title}`).join("; ")}</p>
                )}
                {plan.breakingChanges.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-5 text-zinc-300">
                    {plan.breakingChanges.map((b, i) => (
                      <li key={i}>
                        {b.summary}
                        {b.sourceUrl && <> · <a className="text-sky-300 underline" href={b.sourceUrl}>notes</a></>}
                        <span className="block text-xs text-zinc-400">Migration: {b.migration}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-zinc-400">No breaking changes found in the release notes.</p>
                )}
              </section>
            )}
            {plan.kind === "a11y" && (
              <section className="space-y-2">
                <h4 className="font-medium">Root causes</h4>
                <ol className="list-decimal space-y-1 pl-5 text-zinc-300">
                  {plan.groups.map((g, i) => (
                    <li key={i}>
                      <span className="text-zinc-400">[{g.impact}]</span> {g.rootCause} <span className="text-zinc-500">({g.count} nodes: {g.ruleIds.join(", ")})</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {plan.kind === "docs" && (
              <section className="space-y-2">
                <h4 className="font-medium">Stale statements</h4>
                <ul className="list-disc space-y-1 pl-5 text-zinc-300">
                  {plan.findings.map((f, i) => (
                    <li key={i}>
                      <code className="font-mono">{f.file}</code> › {f.section}: “{f.claim}” <span className="text-zinc-400">→ {f.reality}</span>
                      <span className="ml-1 rounded border border-zinc-700 px-1 text-[10px] uppercase text-zinc-400">
                        {f.source === "check" ? "proven" : "model review"}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {ev && (
              <section className="space-y-2">
                <h4 className="font-medium">Verification attempts</h4>
                <ol className="space-y-1">
                  {ev.attempts.map((a) => (
                    <li key={a.n} className="flex gap-2">
                      <span className={a.ok ? "text-emerald-300" : "text-rose-300"}>{a.ok ? "✓" : "✗"}</span>
                      <span>
                        Attempt {a.n}: {a.ok ? "verified" : a.failure}
                        <span className="text-zinc-500"> · {a.filesChanged.length} files</span>
                      </span>
                    </li>
                  ))}
                </ol>
                {ev.summary && <pre className="whitespace-pre-wrap rounded-lg bg-zinc-950/60 p-3 text-xs text-zinc-300">{ev.summary}</pre>}
              </section>
            )}
            {task.diff && <DiffView diff={task.diff} />}
          </div>
        )}
      </div>
    </article>
  );
}
