import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

/** The worker checks for cancellation between steps and stops cleanly. */
export async function POST(_req: Request, ctx: RouteContext<"/api/runs/[id]/cancel">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const updated = await db
    .update(schema.runs)
    .set({ status: "cancelled", phase: "cancelling" })
    .where(and(eq(schema.runs.id, id), inArray(schema.runs.status, ["queued", "running"])))
    .returning({ id: schema.runs.id });
  if (!updated.length) return Response.json({ error: "run is not active" }, { status: 409 });
  return Response.json({ ok: true });
}
