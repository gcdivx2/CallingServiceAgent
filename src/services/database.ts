import pg from 'pg';

const { Pool } = pg;

export function createDatabasePool(databaseUrl: string | undefined) {
  if (!databaseUrl) return undefined;

  return new Pool({
    connectionString: databaseUrl,
    ssl: process.env.PGSSLMODE === 'require'
      ? { rejectUnauthorized: false }
      : undefined,
    max: Number(process.env.DB_POOL_MAX ?? 10)
  });
}
