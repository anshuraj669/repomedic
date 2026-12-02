import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

export async function GET(_req: Request, ctx: RouteContext<"/api/runs/[id]">) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, id));
  if (!run) return Response.json({ error: "not found" }, { status: 404 });
  const tasks = await db.select().from(schema.tasks).where(eq(schema.tasks.runId, id)).orderBy(asc(schema.tasks.position));
  return Response.json({ run, tasks });
}
