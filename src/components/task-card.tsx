"use client";

import { useState } from "react";
import type { CrossCheck } from "@/lib/types";
import type { EventJson, TaskJson } from "./run-view";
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

const CHECK_ICON: Record<CrossCheck["status"], string> = {
  pass: "✓",
  improved: "↑",
  unchanged: "=",
  regressed: "↓",
  fail: "✕",
  skipped: "–",
};

const KIND_LABEL = { deps: "Dependency", a11y: "Accessibility", docs: "Docs" } as const;
const KIND_TONE = { deps: "text-amber-300", a11y: "text-sky-300", docs: "text-pink-300" } as const;

const ACCENT: Record<string, string> = {
  passed: "border-l-emerald-400",
  failed: "border-l-rose-400",
  patching: "border-l-sky-400",
  verifying: "border-l-violet-400",
};

export function TaskCard({ task, events = [] }: { task: TaskJson; events?: EventJson[] }) {
  const [open, setOpen] = useState(false);
  const ev = task.evidence;
  const plan = task.plan;
  const panelId = `task-${task.id}`;

  return (
    <article
      className={`overflow-hidden rounded-xl border border-l-4 border-zinc-800 bg-zinc-900/60 ${ACCENT[task.status] ?? "border-l-zinc-700"}`}
      aria-labelledby={`${panelId}-title`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs uppercase tracking-wide text-zinc-400">
            <span className={KIND_TONE[task.kind]}>{KIND_LABEL[task.kind]}</span> · risk {task.risk}
            {task.attempts > 1 && ` · ${task.attempts} attempts`}
          </p>
          <h3 id={`${panelId}-title`} className="font-medium">{task.title}</h3>
        </div>
        <div className="flex items-center gap-2">
          {task.prUrl && (
            <a
              href={task.prUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg bg-emerald-400 px-3 py-1 text-xs font-semibold text-zinc-950 hover:bg-emerald-300"
            >
              View PR <span aria-hidden>↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
          <StatusBadge status={task.status} label={task.status === "passed" ? "verified" : task.status === "failed" ? "rejected" : undefined} />
        </div>
      </div>

      {task.error && (
        <div className="mx-4 mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm">
          <p className="text-rose-200">{task.error}</p>
          {task.status === "failed" && (
            <p className="mt-0.5 text-xs text-rose-200/70">RepoMedic would not force this change, so no pull request was opened.</p>
          )}
        </div>
      )}

      {ev && (
        <div className="border-t border-zinc-800 px-4 py-3">
          <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Evidence report</h4>
          <ul className="grid gap-2 sm:grid-cols-2">
            {ev.crossChecks.map((c) => (
              <li
                key={c.name}
                className={`rounded-lg px-3 py-2 ${c.status === "improved" ? "bg-emerald-400/10 ring-1 ring-emerald-400/30" : c.status === "regressed" ? "bg-rose-400/10 ring-1 ring-rose-400/30" : "bg-zinc-950/60"}`}
              >
                <p className="flex items-center justify-between text-xs">
                  <span className="capitalize text-zinc-400">{c.name}</span>
                  <span className={`font-medium ${CHECK_TONE[c.status]}`}>
                    <span aria-hidden className="mr-1">{CHECK_ICON[c.status]}</span>
                    {c.status}
                  </span>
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
          className="flex w-full items-center justify-between px-4 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900"
        >
          <span>{open ? "Hide details" : `Show plan, attempts${task.diff ? " and diff" : ""}`}</span>
          <span aria-hidden className={`text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`}>⌄</span>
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
            {events.length > 0 && <TaskTrace events={events} />}
            {task.diff && <DiffView diff={task.diff} />}
          </div>
        )}
      </div>
    </article>
  );
}

const TRACE_TONE: Record<string, string> = {
  info: "text-zinc-300",
  success: "text-emerald-300",
  warn: "text-amber-200",
  error: "text-rose-300",
};

/** This task's own events, timed from its start: every tool call, check, rejection and repair. */
function TaskTrace({ events }: { events: EventJson[] }) {
  const start = new Date(events[0].createdAt).getTime();
  const end = new Date(events[events.length - 1].createdAt).getTime();
  const fmt = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  return (
    <section className="space-y-2">
      <h4 className="font-medium">
        Trace <span className="font-normal text-zinc-400">· {events.length} steps · {fmt(end - start).slice(1)}</span>
      </h4>
      <ol className="max-h-80 space-y-1 overflow-auto rounded-lg bg-zinc-950/60 p-3 font-mono text-xs">
        {events.map((e) => {
          const [first, ...rest] = e.message.split("\n");
          return (
            <li key={e.id} className="flex gap-3 leading-5">
              <span className="shrink-0 tabular-nums text-zinc-600">{fmt(new Date(e.createdAt).getTime() - start)}</span>
              <span className="min-w-0">
                <span className="text-zinc-500">{e.agent}</span>{" "}
                <span className={`break-words ${TRACE_TONE[e.level] ?? "text-zinc-300"}`}>{first}</span>
                {rest.length > 0 && (
                  <details className="mt-0.5">
                    <summary className="cursor-pointer text-zinc-500">{rest.length} more lines</summary>
                    <pre className="whitespace-pre-wrap break-words text-zinc-400">{rest.join("\n")}</pre>
                  </details>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
