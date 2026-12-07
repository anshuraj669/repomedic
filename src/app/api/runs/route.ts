import { desc, gt, inArray, sql as dsql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { allowedOwners, env, isAdmin, publicPrsAllowed } from "@/lib/env";
import { getRepoInfo, parseRepoUrl } from "@/lib/github";

export const dynamic = "force-dynamic";

const MAX_ACTIVE_RUNS = 6;

const CreateRun = z.object({
  repoUrl: z.string().min(3).max(200),
  branch: z.string().max(100).regex(/^[\w./-]+$/).optional(),
  options: z
    .object({
      agents: z.object({ deps: z.boolean(), a11y: z.boolean(), docs: z.boolean() }),
      maxUpgrades: z.number().int().min(0).max(5),
      openPullRequests: z.boolean(),
    })
    .refine((o) => o.agents.deps || o.agents.a11y || o.agents.docs, "enable at least one agent"),
});

export async function GET() {
  const rows = await db
    .select({
      id: schema.runs.id,
      owner: schema.runs.owner,
      repo: schema.runs.repo,
      status: schema.runs.status,
      phase: schema.runs.phase,
      costUsd: schema.runs.costUsd,
      createdAt: schema.runs.createdAt,
      scheduled: dsql<boolean>`${schema.runs.scheduleId} IS NOT NULL`,
      passed: dsql<number>`(SELECT count(*)::int FROM tasks t WHERE t.run_id = runs.id AND t.status = 'passed')`,
      total: dsql<number>`(SELECT count(*)::int FROM tasks t WHERE t.run_id = runs.id)`,
    })
    .from(schema.runs)
    .orderBy(desc(schema.runs.createdAt))
    .limit(20);
  return Response.json(rows);
}

export async function POST(request: Request) {
  const body = CreateRun.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: body.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  }
  const parsed = parseRepoUrl(body.data.repoUrl);
  if (!parsed) return Response.json({ error: "Enter a GitHub repository URL like https://github.com/owner/repo" }, { status: 400 });

  const admin = isAdmin(request.headers.get("x-repomedic-admin"));
  const options = { ...body.data.options };
  // On a public demo, visitors' runs show their results here but never open pull requests.
  if (!publicPrsAllowed() && !admin) options.openPullRequests = false;

  const allow = allowedOwners();
  if (allow.length && !admin && !allow.includes(parsed.owner.toLowerCase())) {
    return Response.json(
      { error: `This deployment only runs on repositories owned by: ${allow.join(", ")}. Fork the demo repo or self-host to try your own.` },
      { status: 403 },
    );
  }

  const [{ active }] = await db
    .select({ active: dsql<number>`count(*)::int` })
    .from(schema.runs)
    .where(inArray(schema.runs.status, ["queued", "running"]));
  if (active >= MAX_ACTIVE_RUNS) {
    return Response.json({ error: "RepoMedic is busy with other runs. Try again in a few minutes." }, { status: 429 });
  }

  const dailyCap = env().DAILY_BUDGET_USD;
  if (dailyCap > 0 && !admin) {
    const [{ spent }] = await db
      .select({ spent: dsql<number>`coalesce(sum(${schema.runs.costUsd}), 0)::float` })
      .from(schema.runs)
      .where(gt(schema.runs.createdAt, dsql`now() - interval '24 hours'`));
    if (spent >= dailyCap) {
      return Response.json(
        {
          error: `This demo's daily model budget ($${dailyCap.toFixed(2)}) is used up. Open the featured run below to see a complete one, or try again tomorrow.`,
        },
        { status: 429 },
      );
    }
  }

  try {
    await getRepoInfo(parsed.owner, parsed.repo);
  } catch {
    return Response.json({ error: `Repository ${parsed.owner}/${parsed.repo} was not found or is not accessible.` }, { status: 404 });
  }

  const [run] = await db
    .insert(schema.runs)
    .values({
      repoUrl: `https://github.com/${parsed.owner}/${parsed.repo}`,
      owner: parsed.owner,
      repo: parsed.repo,
      branch: body.data.branch ?? null,
      options,
    })
    .returning({ id: schema.runs.id });
  return Response.json({ id: run.id }, { status: 201 });
}
