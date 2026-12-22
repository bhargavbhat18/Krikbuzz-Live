'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { clearAuth, readStoredAuth } from '@/lib/auth';
import type { PublicUser } from '@/lib/types';

export const AUTH_CHANGE_EVENT = 'krikbuzz-auth-change';

export function SiteHeader() {
  const [user, setUser] = useState<PublicUser | null>(null);

  useEffect(() => {
    const sync = () => setUser(readStoredAuth()?.user ?? null);
    sync();
    window.addEventListener(AUTH_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AUTH_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleLogout = () => {
    clearAuth();
    window.dispatchEvent(new Event(AUTH_CHANGE_EVENT));
  };

  return (
    <header className="border-b border-emerald-900 bg-emerald-950 text-white">
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2 px-3 py-2 sm:px-4">
        <Link
          href="/"
          className="flex min-h-[44px] shrink-0 items-center gap-2 rounded-md px-1 text-base font-bold tracking-tight text-white hover:text-emerald-200"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500 text-xs font-black text-emerald-950"
          >
            K
          </span>
          <span>Krikbuzz Live</span>
        </Link>

        <nav aria-label="Account" className="flex items-center gap-1.5 sm:gap-2">
          {user ? (
            <>
              <span className="max-w-[110px] truncate text-xs text-emerald-100 sm:max-w-[160px] sm:text-sm">
                {user.name}
                {user.role === 'admin' ? ' (Admin)' : ''}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[44px] rounded-md border border-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-900 sm:text-sm"
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="inline-flex min-h-[44px] items-center rounded-md px-2.5 text-xs font-semibold text-emerald-100 hover:bg-emerald-900 hover:text-white sm:px-3 sm:text-sm"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="inline-flex min-h-[44px] items-center rounded-md bg-emerald-500 px-3 text-xs font-bold text-emerald-950 hover:bg-emerald-400 sm:text-sm"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
