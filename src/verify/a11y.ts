import { chromium, type Browser } from "playwright-core";
import { AxeBuilder } from "@axe-core/playwright";
import { env } from "@/lib/env";
import { freePort, startServer } from "@/lib/sandbox";
import type { A11yReport, A11yRuleHit, RepoConfig } from "@/lib/types";
import type { Workspace } from "@/lib/workspace";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

let browserPromise: Promise<Browser> | undefined;
function browser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({ executablePath: env().CHROMIUM_PATH || undefined, args: ["--no-sandbox"] })
      .catch((err) => {
        browserPromise = undefined;
        throw err;
      });
  }
  return browserPromise;
}

export async function closeBrowser() {
  const b = await browserPromise?.catch(() => undefined);
  browserPromise = undefined;
  await b?.close();
}

/**
 * Starts the built app and runs axe-core against each configured route.
 * Requires a successful build first. Every number here is measured, not estimated.
 */
export async function auditAccessibility(
  ws: Workspace,
  config: RepoConfig,
  opts: { screenshots?: boolean } = {},
): Promise<A11yReport> {
  if (!config.start) return empty("no start command to serve the app");
  const routes = (config.routes?.length ? config.routes : ["/"]).slice(0, 8);
  const port = config.port ?? (await freePort());
  const server = await startServer(config.start, ws.dir, port);
  const context = await (await browser()).newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const hits = new Map<string, A11yRuleHit>();
    const screenshots: Record<string, string> = {};
    for (const route of routes) {
      const page = await context.newPage();
      try {
        await page.goto(server.url + route, { waitUntil: "networkidle", timeout: 30_000 });
        const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
        for (const v of result.violations) {
          const key = `${route}::${v.id}`;
          hits.set(key, {
            id: v.id,
            impact: (v.impact ?? "unknown") as A11yRuleHit["impact"],
            help: v.help,
            helpUrl: v.helpUrl,
            count: v.nodes.length,
            targets: v.nodes.slice(0, 8).map((n) => n.target.join(" ")),
            route,
          });
        }
        if (opts.screenshots) {
          const png = await page.screenshot({ type: "jpeg", quality: 60, fullPage: false });
          screenshots[route] = `data:image/jpeg;base64,${png.toString("base64")}`;
        }
      } finally {
        await page.close();
      }
    }
    const rules = [...hits.values()].sort((a, b) => severity(b.impact) - severity(a.impact) || b.count - a.count);
    const byImpact: Record<string, number> = {};
    for (const r of rules) byImpact[r.impact] = (byImpact[r.impact] ?? 0) + r.count;
    return {
      total: rules.reduce((n, r) => n + r.count, 0),
      byImpact,
      rules,
      routes,
      screenshots: opts.screenshots ? screenshots : undefined,
    };
  } finally {
    await context.close();
    server.stop();
  }
}

function empty(reason: string): A11yReport {
  return { skipped: reason, total: 0, byImpact: {}, rules: [], routes: [] };
}

export function severity(impact: string): number {
  return { critical: 4, serious: 3, moderate: 2, minor: 1 }[impact] ?? 0;
}
