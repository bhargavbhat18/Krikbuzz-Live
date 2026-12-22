import 'dotenv/config';
import { readFileSync } from 'node:fs';
import type { SignOptions } from 'jsonwebtoken';
import pg from 'pg';
import { createApp, MATCH, parseTrustProxy } from './app.ts';
import { validateDatabaseUrl, validateJwtSecret } from './auth.ts';

let databaseUrl: string;
let jwtSecret: string;
try {
  databaseUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  jwtSecret = validateJwtSecret(process.env.JWT_SECRET);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const jwtExpiresIn = (process.env.JWT_EXPIRES_IN || '1h') as SignOptions['expiresIn'];
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:3000';
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
const db = new pg.Pool({ connectionString: databaseUrl });
await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

const { server, reconcileMatch, startSimulator } = createApp({
  db,
  jwtSecret,
  jwtExpiresIn,
  corsOrigin,
  trustProxy,
});
await reconcileMatch(MATCH);
startSimulator();

const port = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 4000;
server.listen(port, () => console.log(`Server running on port ${port}`));
