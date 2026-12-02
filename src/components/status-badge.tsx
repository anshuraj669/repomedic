const STYLES: Record<string, string> = {
  queued: "border-zinc-600 text-zinc-300",
  running: "border-sky-400/50 bg-sky-400/10 text-sky-200",
  patching: "border-sky-400/50 bg-sky-400/10 text-sky-200",
  verifying: "border-violet-400/50 bg-violet-400/10 text-violet-200",
  succeeded: "border-emerald-400/50 bg-emerald-400/10 text-emerald-200",
  passed: "border-emerald-400/50 bg-emerald-400/10 text-emerald-200",
  verified: "border-emerald-400/50 bg-emerald-400/10 text-emerald-200",
  failed: "border-rose-400/50 bg-rose-400/10 text-rose-200",
  rejected: "border-rose-400/50 bg-rose-400/10 text-rose-200",
  cancelled: "border-zinc-600 text-zinc-400",
  skipped: "border-zinc-600 text-zinc-400",
  planned: "border-zinc-600 text-zinc-300",
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const live = status === "running" || status === "patching" || status === "verifying";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${STYLES[status] ?? STYLES.queued}`}>
      {live && <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
      {label ?? status}
    </span>
  );
}
