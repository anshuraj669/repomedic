"use client";

import { useEffect, useRef } from "react";
import type { EventJson } from "./run-view";

const AGENT_COLOR: Record<string, string> = {
  orchestrator: "text-zinc-300",
  verifier: "text-violet-300",
  "deps-agent": "text-amber-300",
  "a11y-agent": "text-sky-300",
  "docs-agent": "text-pink-300",
};

const LEVEL_COLOR: Record<string, string> = {
  info: "text-zinc-300",
  success: "text-emerald-300",
  warn: "text-amber-200",
  error: "text-rose-300",
};

export function ActivityFeed({ events, live }: { events: EventJson[]; live: boolean }) {
  const end = useRef<HTMLLIElement>(null);
  const box = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const el = box.current;
    // Follow the tail only if the reader is already near the bottom.
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) end.current?.scrollIntoView({ block: "nearest" });
  }, [events.length]);

  return (
    <aside aria-labelledby="activity-heading" className="lg:sticky lg:top-6 lg:self-start">
      <h2 id="activity-heading" className="mb-3 flex items-center gap-2 text-lg font-semibold">
        Agent activity
        {live && <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" aria-label="live" />}
      </h2>
      <ol
        ref={box}
        className="max-h-[70vh] space-y-1.5 overflow-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs"
        aria-live="polite"
        aria-relevant="additions"
      >
        {events.length === 0 && <li className="text-zinc-500">Waiting for the worker…</li>}
        {events.map((e) => (
          <li key={e.id} className="leading-5">
            <span className="text-zinc-600">{new Date(e.createdAt).toLocaleTimeString()} </span>
            <span className={AGENT_COLOR[e.agent] ?? "text-zinc-300"}>{e.agent}</span>{" "}
            <span className={`whitespace-pre-wrap break-words ${LEVEL_COLOR[e.level]}`}>{e.message}</span>
          </li>
        ))}
        <li ref={end} aria-hidden />
      </ol>
    </aside>
  );
}
