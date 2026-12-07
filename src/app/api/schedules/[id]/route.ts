import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { isAdmin } from "@/lib/env";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;
const Patch = z.object({ enabled: z.boolean() });

/** Owner only: pause or resume a schedule. */
export async function PATCH(request: Request, ctx: RouteContext<"/api/schedules/[id]">) {
  if (!isAdmin(request.headers.get("x-repomedic-admin"))) return Response.json({ error: "forbidden" }, { status: 403 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const body = Patch.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "expected { enabled: boolean }" }, { status: 400 });
  const rows = await db.update(schema.schedules).set(body.data).where(eq(schema.schedules.id, id)).returning({ id: schema.schedules.id });
  return rows.length ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 });
}

/** Owner only: delete a schedule. Runs it already started are kept. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/schedules/[id]">) {
  if (!isAdmin(request.headers.get("x-repomedic-admin"))) return Response.json({ error: "forbidden" }, { status: 403 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const rows = await db.delete(schema.schedules).where(eq(schema.schedules.id, id)).returning({ id: schema.schedules.id });
  return rows.length ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 });
}
