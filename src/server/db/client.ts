import { config } from "dotenv";
import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

config({ path: ".env.local" });

// The connection is created the first time it is used, not when this file is imported.
// That way `npm run build` works on a machine with no database settings, and the error
// below appears only when something really tries to talk to the database.
//
// Limited role (syn_app). It cannot bypass row-level security.
// Reuse one pool in dev, where Next.js reloads modules often.
const g = globalThis as unknown as { __synPool?: Pool; __synDb?: NodePgDatabase<typeof schema> };

function getPool(): Pool {
  if (!g.__synPool) {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local");
    }
    g.__synPool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return g.__synPool;
}

function getDb(): NodePgDatabase<typeof schema> {
  return (g.__synDb ??= drizzle(getPool(), { schema }));
}

function lazy<T extends object>(get: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const real = get();
      const value = Reflect.get(real, prop, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
  });
}

export const pool: Pool = lazy(getPool);
export const db: NodePgDatabase<typeof schema> = lazy(getDb);
export type Db = typeof db;
