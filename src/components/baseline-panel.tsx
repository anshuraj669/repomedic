import type { Baseline } from "@/lib/types";
import { provable } from "@/lib/metrics";

export function BaselinePanel({ baseline }: { baseline: Baseline }) {
  const b = baseline;
  const cards = [
    {
      label: "Build",
      value: b.build.skipped ? "n/a" : b.build.ok ? "passing" : "failing",
      tone: b.build.skipped ? "muted" : b.build.ok ? "good" : "bad",
      hint: b.build.command || b.build.skipped,
    },
    {
      label: "Tests",
      value: b.test.skipped
        ? "n/a"
        : b.test.tests
          ? `${b.test.tests.passed}/${b.test.tests.passed + b.test.tests.failed} pass`
          : b.test.ok
            ? "passing"
            : "failing",
      tone: b.test.skipped ? "muted" : b.test.ok ? "good" : "bad",
      hint: b.test.skipped ?? (b.test.tests?.failed ? `${b.test.tests.failed} failing · ${b.test.command}` : b.test.command),
    },
    b.a11y && {
      label: "WCAG violations",
      value: b.a11y.skipped ? "n/a" : String(b.a11y.total),
      tone: b.a11y.skipped ? "muted" : b.a11y.total ? "bad" : "good",
      hint: b.a11y.skipped ?? impactLine(b.a11y.byImpact),
    },
    b.docs && {
      label: "Provably stale docs",
      value: b.docs.skipped ? "n/a" : String(provable(b.docs.findings)),
      tone: b.docs.skipped ? "muted" : provable(b.docs.findings) ? "bad" : "good",
      hint:
        b.docs.skipped ??
        `+${b.docs.findings.length - provable(b.docs.findings)} more from model review`,
    },
    {
      label: "Outdated packages",
      value: String(b.outdated.length),
      tone: b.outdated.length ? "warn" : "good",
      hint: (() => {
        const vuln = b.outdated.filter((d) => d.vulnerabilities.length).length;
        return vuln ? `${vuln} with known vulnerabilities` : "no known vulnerabilities";
      })(),
    },
  ].filter(Boolean) as { label: string; value: string; tone: string; hint?: string }[];

  const tone: Record<string, string> = {
    good: "text-emerald-300",
    bad: "text-rose-300",
    warn: "text-amber-300",
    muted: "text-zinc-400",
  };

  return (
    <section aria-labelledby="baseline-heading" className="space-y-3">
      <div>
        <h2 id="baseline-heading" className="text-lg font-semibold">Baseline</h2>
        <p className="text-sm text-zinc-400">
          Measured before any change{b.config.docs?.length ? <> · docs checked: <span className="font-mono text-zinc-300">{b.config.docs.join(", ")}</span></> : null}
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {cards.map((c) => (
          <li key={c.label} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
            <p className="text-xs text-zinc-400">{c.label}</p>
            <p className={`mt-1 font-mono text-lg tabular-nums ${tone[c.tone]}`}>{c.value}</p>
            {c.hint && <p className="mt-1 break-words text-xs leading-snug text-zinc-500">{c.hint}</p>}
          </li>
        ))}
      </ul>
      {b.a11y?.screenshots && Object.keys(b.a11y.screenshots).length > 0 && (
        <details className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-sm">
          <summary className="cursor-pointer text-zinc-300">Audited pages ({Object.keys(b.a11y.screenshots).length})</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {Object.entries(b.a11y.screenshots).map(([route, src]) => (
              <figure key={route} className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={`Screenshot of ${route} at the start of the run`} className="rounded-lg border border-zinc-800" />
                <figcaption className="font-mono text-xs text-zinc-400">{route}</figcaption>
              </figure>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function impactLine(byImpact: Record<string, number>) {
  return ["critical", "serious", "moderate", "minor"]
    .filter((k) => byImpact[k])
    .map((k) => `${byImpact[k]} ${k}`)
    .join(" · ") || "none";
}
