import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import * as schema from "./schema.js";

export type AppDb =
  | NodePgDatabase<typeof schema>
  | PgliteDatabase<typeof schema>;

export function createPgPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl });
}

export function createDb(pool: pg.Pool): NodePgDatabase<typeof schema> {
  return drizzle(pool, { schema });
}

export function getInitialMigrationSql(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const drizzleDir = path.resolve(here, "../../drizzle");
  const files = readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.map((f) => readFileSync(path.join(drizzleDir, f), "utf8")).join("\n\n");
}

export async function ensurePgSchema(pool: pg.Pool): Promise<void> {
  const sql = getInitialMigrationSql();
  await pool.query(sql);
}
