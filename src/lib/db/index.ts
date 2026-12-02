import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { env } from "@/lib/env";

declare global {
  var __repomedicSql: ReturnType<typeof postgres> | undefined;
}

// Reuse one pool across Next.js hot reloads in dev.
const sql =
  globalThis.__repomedicSql ??
  postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, prepare: false, onnotice: () => {} });
if (process.env.NODE_ENV !== "production") globalThis.__repomedicSql = sql;

export const db = drizzle(sql, { schema });
export { sql, schema };
