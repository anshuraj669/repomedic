// Small display helpers shared by client components.

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString();
}

/** Client-side mirror of parseRepoUrl in lib/github.ts (which can't be bundled for the browser). */
export function looksLikeRepo(input: string): boolean {
  const t = input.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  return /^https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+(?:\/.*)?$/i.test(t) || /^[\w.-]+\/[\w.-]+$/.test(t);
}
