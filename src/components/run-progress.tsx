const STEPS = [
  { key: "clone", label: "Clone & install" },
  { key: "baseline", label: "Measure baseline" },
  { key: "plan", label: "Plan" },
  { key: "fix", label: "Fix & verify" },
  { key: "done", label: "Done" },
] as const;

/** Index of the step the run is on (or reached, for a finished run). */
function stepIndex(status: string, phase: string, hasBaseline: boolean, taskCount: number, startedBaseline: boolean): number {
  if (status === "succeeded") return STEPS.length - 1;
  if (status === "queued" || phase === "queued" || phase === "starting") return 0;
  if (phase === "cloning" || phase === "installing") return 0;
  if (phase === "baseline") return 1;
  if (phase === "planning") return 2;
  if (phase.startsWith("task ")) return 3;
  // Failed or cancelled: the phase no longer says where it stopped, so infer it from what was saved.
  if (taskCount) return 3;
  if (hasBaseline) return 2;
  if (startedBaseline) return 1;
  return 0;
}

export function RunProgress({
  status,
  phase,
  hasBaseline,
  taskCount,
  startedBaseline = false,
}: {
  status: string;
  phase: string;
  hasBaseline: boolean;
  taskCount: number;
  /** The verifier logged activity, so the run got as far as measuring the baseline. */
  startedBaseline?: boolean;
}) {
  const current = stepIndex(status, phase, hasBaseline, taskCount, startedBaseline);
  const stopped = status === "failed" || status === "cancelled";
  const active = status === "queued" || status === "running";
  const taskDetail = phase.startsWith("task ") ? phase : null;

  return (
    <nav aria-label="Run progress">
      <ol className="flex items-center gap-1 sm:gap-2">
        {STEPS.map((s, i) => {
          const done = i < current || status === "succeeded";
          const here = i === current && !done;
          const failedHere = here && stopped;
          const dot = done
            ? "border-emerald-400 bg-emerald-400 text-zinc-950"
            : failedHere
              ? "border-rose-400 bg-rose-400/15 text-rose-300"
              : here
                ? "border-sky-400 bg-sky-400/15 text-sky-200"
                : "border-zinc-700 text-zinc-500";
          return (
            <li
              key={s.key}
              className="flex min-w-0 flex-1 items-center gap-2"
              aria-current={here ? "step" : undefined}
            >
              <span
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border text-[11px] font-semibold ${dot} ${here && active ? "animate-pulse" : ""}`}
                aria-hidden
              >
                {done ? "✓" : failedHere ? "✕" : i + 1}
              </span>
              <span className={`hidden min-w-0 truncate text-xs sm:block ${done ? "text-zinc-300" : here ? "font-medium text-zinc-100" : "text-zinc-500"}`}>
                {s.label}
                {here && s.key === "fix" && taskDetail && active && <span className="ml-1 font-mono text-sky-300">({taskDetail})</span>}
              </span>
              <span className="sr-only">
                {s.label}: {done ? "complete" : failedHere ? (status === "cancelled" ? "cancelled" : "failed") : here ? "in progress" : "not started"}
              </span>
              {i < STEPS.length - 1 && (
                <span aria-hidden className={`h-px min-w-3 flex-1 ${done ? "bg-emerald-400/60" : "bg-zinc-800"}`} />
              )}
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-zinc-400 sm:hidden">
        Step {current + 1} of {STEPS.length}: {STEPS[current].label}
        {taskDetail && active && current === 3 && ` (${taskDetail})`}
      </p>
    </nav>
  );
}
