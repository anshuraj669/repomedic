import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * The complete record of one run as a single JSON file: options, measured baseline, every task with its
 * plan, attempts, diff and evidence, and every agent event in order. Screenshots are dropped to keep it small.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/runs/[id]/trace">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, id));
  if (!run) return Response.json({ error: "not found" }, { status: 404 });
  const [tasks, events] = await Promise.all([
    db.select().from(schema.tasks).where(eq(schema.tasks.runId, id)).orderBy(asc(schema.tasks.position)),
    db.select().from(schema.events).where(eq(schema.events.runId, id)).orderBy(asc(schema.events.id)),
  ]);
  const { lockedBy: _worker, ...publicRun } = run; // eslint-disable-line @typescript-eslint/no-unused-vars
  const baseline = run.baseline?.a11y ? { ...run.baseline, a11y: { ...run.baseline.a11y, screenshots: undefined } } : run.baseline;
  const trace = { format: "repomedic-trace/1", run: { ...publicRun, baseline }, tasks, events };
  return new Response(JSON.stringify(trace, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="repomedic-trace-${id.slice(0, 8)}.json"`,
    },
  });
}
