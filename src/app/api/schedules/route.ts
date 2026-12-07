import { desc, eq, sql as dsql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { isAdmin } from "@/lib/env";
import { getRepoInfo, parseRepoUrl } from "@/lib/github";

export const dynamic = "force-dynamic";

const CreateSchedule = z.object({
  repoUrl: z.string().min(3).max(200),
  branch: z.string().max(100).regex(/^[\w./-]+$/).optional(),
  intervalHours: z.number().int().min(1).max(24 * 31).default(168),
  /** First run time; defaults to now (the worker picks it up within a minute). */
  startAt: z.iso.datetime().optional(),
  options: z
    .object({
      agents: z.object({ deps: z.boolean(), a11y: z.boolean(), docs: z.boolean() }),
      maxUpgrades: z.number().int().min(0).max(5),
      openPullRequests: z.boolean(),
    })
    .refine((o) => o.agents.deps || o.agents.a11y || o.agents.docs, "enable at least one agent"),
});

/** Schedules with the outcome of their latest run. Public: it shows what runs unattended. */
export async function GET() {
  const rows = await db
    .select({
      id: schema.schedules.id,
      owner: schema.schedules.owner,
      repo: schema.schedules.repo,
      intervalHours: schema.schedules.intervalHours,
      nextRunAt: schema.schedules.nextRunAt,
      enabled: schema.schedules.enabled,
      options: schema.schedules.options,
      lastRunId: schema.schedules.lastRunId,
      lastStatus: schema.runs.status,
      lastPassed: dsql<number>`(SELECT count(*)::int FROM tasks t WHERE t.run_id = ${schema.schedules.lastRunId} AND t.status = 'passed')`,
      lastTotal: dsql<number>`(SELECT count(*)::int FROM tasks t WHERE t.run_id = ${schema.schedules.lastRunId})`,
    })
    .from(schema.schedules)
    .leftJoin(schema.runs, eq(schema.runs.id, schema.schedules.lastRunId))
    .orderBy(desc(schema.schedules.createdAt))
    .limit(50);
  return Response.json(rows);
}

/** Owner only: schedules spend model budget unattended. */
export async function POST(request: Request) {
  if (!isAdmin(request.headers.get("x-repomedic-admin"))) {
    return Response.json({ error: "Only the owner of this deployment can create schedules." }, { status: 403 });
  }
  const body = CreateSchedule.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  const parsed = parseRepoUrl(body.data.repoUrl);
  if (!parsed) return Response.json({ error: "Enter a GitHub repository URL like https://github.com/owner/repo" }, { status: 400 });
  try {
    await getRepoInfo(parsed.owner, parsed.repo);
  } catch {
    return Response.json({ error: `Repository ${parsed.owner}/${parsed.repo} was not found or is not accessible.` }, { status: 404 });
  }
  const [row] = await db
    .insert(schema.schedules)
    .values({
      repoUrl: `https://github.com/${parsed.owner}/${parsed.repo}`,
      owner: parsed.owner,
      repo: parsed.repo,
      branch: body.data.branch ?? null,
      options: body.data.options,
      intervalHours: body.data.intervalHours,
      nextRunAt: body.data.startAt ? new Date(body.data.startAt) : new Date(),
    })
    .returning({ id: schema.schedules.id });
  return Response.json({ id: row.id }, { status: 201 });
}
