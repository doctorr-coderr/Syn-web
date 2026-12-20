import { config } from "dotenv";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

config({ path: ".env.local" });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local");
}

// Limited role (syn_app). It cannot bypass row-level security.
// Reuse one pool in dev, where Next.js reloads modules often.
const g = globalThis as unknown as { __synPool?: Pool };
export const pool = g.__synPool ?? new Pool({ connectionString: process.env.DATABASE_URL });
if (process.env.NODE_ENV !== "production") g.__synPool = pool;

export const db = drizzle(pool, { schema });
export type Db = typeof db;
