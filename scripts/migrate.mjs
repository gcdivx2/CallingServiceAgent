import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import 'dotenv/config';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Missing required environment variable: DATABASE_URL');

const pool = new pg.Pool({
  connectionString: databaseUrl,
  ssl: process.env.PGSSLMODE === 'require'
    ? { rejectUnauthorized: false }
    : undefined
});

const migrationsDirectory = path.resolve('migrations');
const filenames = (await fs.readdir(migrationsDirectory))
  .filter(filename => filename.endsWith('.sql'))
  .sort();

const client = await pool.connect();

try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);

  for (const filename of filenames) {
    const applied = await client.query(
      'SELECT 1 FROM schema_migrations WHERE filename = $1',
      [filename]
    );

    if (applied.rowCount) {
      console.log(`Skipping ${filename}`);
      continue;
    }

    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8');

    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [filename]
      );
      await client.query('COMMIT');
      console.log(`Applied ${filename}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  client.release();
  await pool.end();
}
