import { and, asc, eq, gt } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Incremental event feed: GET ?after=<last id seen>. Polling keeps it proxy-friendly. */
export async function GET(req: Request, ctx: RouteContext<"/api/runs/[id]/events">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json([], { status: 404 });
  const after = Number(new URL(req.url).searchParams.get("after") ?? 0) || 0;
  const rows = await db
    .select()
    .from(schema.events)
    .where(and(eq(schema.events.runId, id), gt(schema.events.id, after)))
    .orderBy(asc(schema.events.id))
    .limit(500);
  return Response.json(rows);
}
