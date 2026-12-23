import 'dotenv/config';
import { readFileSync } from 'node:fs';
import type { SignOptions } from 'jsonwebtoken';
import pg from 'pg';
import { createApp, MATCH, parseTrustProxy } from './app.ts';
import { validateDatabaseUrl, validateJwtSecret } from './auth.ts';
import { createRedisCluster, type ClusterAdapter } from './cluster.ts';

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

const redisUrl = process.env.REDIS_URL?.trim();
let cluster: ClusterAdapter | undefined;
if (redisUrl) {
  cluster = await createRedisCluster(redisUrl);
  console.log('Redis cluster pub/sub enabled');
}

const { server, wss, reconcileMatch, startSimulator, stopSimulator, stopCluster, clusterReady } =
  createApp({
    db,
    jwtSecret,
    jwtExpiresIn,
    corsOrigin,
    trustProxy,
    cluster,
  });
await clusterReady;
await reconcileMatch(MATCH);
startSimulator();

const port = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 4000;
server.listen(port, () => console.log(`Server running on port ${port}`));

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopSimulator();
  stopCluster();
  await new Promise<void>((r) => server.close(() => r()));
  wss.close();
  await cluster?.close();
  await db.end();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
