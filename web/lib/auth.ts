import { getApiUrl } from './config.ts';
import type { AuthResponse } from './types.ts';

const STORAGE_KEY = 'krikbuzz_auth';

export function readStoredAuth(): AuthResponse | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthResponse;
    if (
      typeof parsed?.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed?.user?.email === 'string' &&
      typeof parsed?.user?.name === 'string'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAuth(auth: AuthResponse): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
}

export function clearAuth(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(STORAGE_KEY);
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: string;
      details?: { field?: string; message?: string }[];
    };
    if (Array.isArray(data.details) && data.details.length > 0) {
      const first = data.details[0]?.message;
      if (first) return first;
    }
    if (typeof data.error === 'string' && data.error.length > 0) {
      return data.error;
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return fallback;
}

export async function loginRequest(email: string, password: string): Promise<AuthResponse> {
  const res = await fetch(`${getApiUrl()}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Could not log in. Please try again.'));
  }
  return (await res.json()) as AuthResponse;
}

export async function signupRequest(
  name: string,
  email: string,
  password: string,
): Promise<AuthResponse> {
  const res = await fetch(`${getApiUrl()}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Could not create account. Please try again.'));
  }
  return (await res.json()) as AuthResponse;
}
