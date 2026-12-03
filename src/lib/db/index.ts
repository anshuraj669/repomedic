import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { env } from "@/lib/env";

type Sql = ReturnType<typeof postgres>;
type Db = PostgresJsDatabase<typeof schema>;

declare global {
  var __repomedicDb: { sql: Sql; db: Db } | undefined;
}

/**
 * Connect on first use, not at import: `next build` imports route modules to
 * collect page data, and DATABASE_URL only exists at runtime.
 * One pool is reused across Next.js hot reloads in dev.
 */
function connection() {
  if (!globalThis.__repomedicDb) {
    const sql = postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, prepare: false, onnotice: () => {} });
    globalThis.__repomedicDb = { sql, db: drizzle(sql, { schema }) };
  }
  return globalThis.__repomedicDb;
}

function lazy<T extends object>(get: () => T): T {
  return new Proxy(function () {} as unknown as T, {
    get: (_t, prop) => {
      const target = get() as Record<PropertyKey, unknown>;
      const value = target[prop];
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
    // postgres.js `sql` is a tagged-template function.
    apply: (_t, _this, args) => (get() as unknown as (...a: unknown[]) => unknown)(...args),
  });
}

export const db: Db = lazy(() => connection().db);
export const sql: Sql = lazy(() => connection().sql);
export { schema };
