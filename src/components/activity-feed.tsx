"use client";

import { useEffect, useRef, useState } from "react";
import type { EventJson } from "./run-view";

const AGENT_COLOR: Record<string, string> = {
  orchestrator: "text-zinc-300",
  verifier: "text-violet-300",
  "deps-agent": "text-amber-300",
  "a11y-agent": "text-sky-300",
  "docs-agent": "text-pink-300",
};

const AGENT_DOT: Record<string, string> = {
  orchestrator: "bg-zinc-400",
  verifier: "bg-violet-400",
  "deps-agent": "bg-amber-400",
  "a11y-agent": "bg-sky-400",
  "docs-agent": "bg-pink-400",
};

const LEVEL_COLOR: Record<string, string> = {
  info: "text-zinc-300",
  success: "text-emerald-300",
  warn: "text-amber-200",
  error: "text-rose-300",
};

const NEAR_BOTTOM = 120;

export function ActivityFeed({ events, live, traceUrl }: { events: EventJson[]; live: boolean; traceUrl?: string }) {
  const box = useRef<HTMLOListElement>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [pinned, setPinned] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const seen = useRef(events.length);

  const agents = Array.from(new Set(events.map((e) => e.agent)));
  const shown = filter ? events.filter((e) => e.agent === filter) : events;
  const problems = events.filter((e) => e.level === "error" || e.level === "warn").length;

  useEffect(() => {
    const added = events.length - seen.current;
    seen.current = events.length;
    // Follow the tail only if the reader is already at the bottom; otherwise count what they haven't seen.
    // Scroll the log box itself, never the page.
    if (pinned && box.current) box.current.scrollTop = box.current.scrollHeight;
    else if (added > 0) setUnseen((n) => n + added);
  }, [events.length, pinned]);

  function onScroll() {
    const el = box.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    setPinned(atBottom);
    if (atBottom) setUnseen(0);
  }

  function jumpToLatest() {
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" });
    setPinned(true);
    setUnseen(0);
  }

  return (
    <aside aria-labelledby="activity-heading" className="lg:sticky lg:top-6 lg:self-start">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="activity-heading" className="flex items-center gap-2 text-lg font-semibold">
          Agent activity
          {live && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-400/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
              <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
              live
            </span>
          )}
        </h2>
        <span className="flex items-center gap-3 text-xs text-zinc-500">
          <span>
            {events.length} event{events.length === 1 ? "" : "s"}{problems ? ` · ${problems} warning${problems === 1 ? "" : "s"}` : ""}
          </span>
          {traceUrl && events.length > 0 && (
            <a href={traceUrl} download className="text-zinc-300 underline-offset-4 hover:text-zinc-100 hover:underline">
              Download trace
            </a>
          )}
        </span>
      </div>

      {agents.length > 1 && (
        <div role="group" aria-label="Filter by agent" className="mb-2 flex flex-wrap gap-1.5">
          {[null, ...agents].map((a) => {
            const on = filter === a;
            return (
              <button
                key={a ?? "all"}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(a)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${on ? "border-zinc-500 bg-zinc-800 text-zinc-100" : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"}`}
              >
                {a && <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${AGENT_DOT[a] ?? "bg-zinc-400"}`} />}
                {a ?? "all"}
              </button>
            );
          })}
        </div>
      )}

      <div className="relative">
        <ol
          ref={box}
          onScroll={onScroll}
          tabIndex={0}
          aria-label="Activity log"
          className="max-h-[50vh] space-y-1.5 overflow-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs lg:max-h-[70vh]"
          aria-live={filter ? "off" : "polite"}
          aria-relevant="additions"
        >
          {events.length === 0 && (
            <li className="flex items-center gap-2 text-zinc-500">
              {live && <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-700 border-t-sky-400" />}
              {live ? "Waiting for the worker to pick up this run…" : "No activity was recorded."}
            </li>
          )}
          {shown.map((e) => (
            <li
              key={e.id}
              className={`leading-5 ${e.level === "error" ? "-mx-1 rounded bg-rose-500/10 px-1" : e.level === "warn" ? "-mx-1 rounded bg-amber-400/5 px-1" : ""}`}
            >
              <time dateTime={e.createdAt} className="text-zinc-600">
                {new Date(e.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}{" "}
              </time>
              <span className={AGENT_COLOR[e.agent] ?? "text-zinc-300"}>{e.agent}</span>{" "}
              <span className={`whitespace-pre-wrap break-words ${LEVEL_COLOR[e.level]}`}>{e.message}</span>
            </li>
          ))}
        </ol>
        {!pinned && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900/95 px-3 py-1 text-xs text-zinc-200 shadow-lg hover:border-zinc-500"
          >
            {unseen ? `${unseen} new · ` : ""}Jump to latest <span aria-hidden>↓</span>
          </button>
        )}
      </div>
    </aside>
  );
}
