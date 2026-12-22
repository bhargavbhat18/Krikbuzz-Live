import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { adminSeedSchema, hashPassword, validateDatabaseUrl, type PublicUser } from './auth.ts';
import type { DbClientLike } from './simulator.ts';

export async function seedAdmin(
  db: DbClientLike,
  env: { ADMIN_NAME?: string; ADMIN_EMAIL?: string; ADMIN_PASSWORD?: string },
): Promise<PublicUser> {
  const parsed = adminSeedSchema.safeParse({
    name: env.ADMIN_NAME || undefined,
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
  });
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid admin seed env vars: ${details}`);
  }
  const { name, email, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  const result = await db.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1,$2,$3,'admin')
     ON CONFLICT (email) DO UPDATE
       SET name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           role = 'admin'
     RETURNING id, name, email, role`,
    [name, email, passwordHash],
  );
  return result.rows[0] as PublicUser;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let databaseUrl: string;
  try {
    databaseUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
  const db = new pg.Pool({ connectionString: databaseUrl });
  try {
    await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
    const admin = await seedAdmin(db, process.env);
    console.log(`Seeded admin user id=${admin.id} email=${admin.email} role=${admin.role}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
