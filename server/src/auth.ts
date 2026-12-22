import bcrypt from 'bcrypt';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { RequestHandler } from 'express';
import { z } from 'zod';

export type Role = 'fan' | 'admin';

export type PublicUser = {
  id: number;
  name: string;
  email: string;
  role: Role;
};

export type AuthUser = {
  id: number;
  email: string;
  role: Role;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const BCRYPT_ROUNDS = 10;
export const MIN_JWT_SECRET_LENGTH = 32;

export function validateJwtSecret(jwtSecret: string | undefined): string {
  if (!jwtSecret || jwtSecret.trim().length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be set and at least ${MIN_JWT_SECRET_LENGTH} characters long`);
  }
  return jwtSecret;
}

export function validateDatabaseUrl(databaseUrl: string | undefined): string {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error('DATABASE_URL must be set');
  }
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error('invalid protocol');
    }
  } catch {
    throw new Error('DATABASE_URL must be a valid postgres:// or postgresql:// URL');
  }
  return databaseUrl;
}

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Invalid email address'))
  .refine((value) => value.length <= 255, 'Email must be at most 255 characters');

export const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(100, 'Name must be at most 100 characters'),
  email: emailSchema,
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters'),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(1, 'Password is required')
    .max(72, 'Password must be at most 72 characters'),
});

export const adminSeedSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'ADMIN_NAME must not be empty')
    .max(100, 'ADMIN_NAME must be at most 100 characters')
    .default('Admin'),
  email: emailSchema,
  password: z
    .string()
    .min(8, 'ADMIN_PASSWORD must be at least 8 characters')
    .max(72, 'ADMIN_PASSWORD must be at most 72 characters'),
});

export const matchIdSchema = z
  .string()
  .trim()
  .min(1, 'Match ID is required')
  .max(100, 'Match ID must be at most 100 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Match ID contains invalid characters');

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(
  user: Pick<PublicUser, 'id' | 'email' | 'role'>,
  jwtSecret: string,
  expiresIn: SignOptions['expiresIn'] = '1h',
): string {
  return jwt.sign(
    { sub: String(user.id), email: user.email, role: user.role },
    jwtSecret,
    { algorithm: 'HS256', expiresIn },
  );
}

export function verifyToken(token: string, jwtSecret: string): AuthUser {
  const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Invalid token payload');
  }
  const id = Number(payload.sub);
  const email = payload.email;
  const role = payload.role;
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('Invalid token subject');
  }
  if (typeof email !== 'string' || email.length === 0) {
    throw new Error('Invalid token email');
  }
  if (role !== 'fan' && role !== 'admin') {
    throw new Error('Invalid token role');
  }
  return { id, email, role };
}

export function createRequireAuth(jwtSecret: string): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
    if (!match) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      req.user = verifyToken(match[1], jwtSecret);
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

export const requireAdmin: RequestHandler = (req, res, next) => {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
};

export function formatZodError(error: z.ZodError) {
  return {
    error: 'Invalid input',
    details: error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}
