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
    <header className="glass-header sticky top-0 z-40 text-white">
      <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2 px-3 py-2 sm:px-5">
        <Link
          href="/"
          className="flex min-h-[44px] shrink-0 items-center gap-2 rounded-full px-1.5 text-base font-bold tracking-tight text-white transition-colors hover:text-emerald-200"
        >
          <span
            aria-hidden="true"
            className="glass-btn-primary inline-flex h-8 w-8 items-center justify-center rounded-full text-xs font-black"
          >
            K
          </span>
          <span>Krikbuzz Live</span>
        </Link>

        <nav aria-label="Account" className="flex items-center gap-1.5 sm:gap-2">
          {user ? (
            <>
              <span className="max-w-[100px] truncate text-xs font-medium text-emerald-100 sm:max-w-[180px] sm:text-sm">
                {user.name}
                {user.role === 'admin' ? ' (Admin)' : ''}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="glass-btn min-h-[40px] rounded-full px-3.5 text-xs font-semibold sm:text-sm"
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="glass-btn inline-flex min-h-[40px] items-center rounded-full px-3 text-xs font-semibold sm:px-3.5 sm:text-sm"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="glass-btn-primary inline-flex min-h-[40px] items-center rounded-full px-3.5 text-xs font-bold sm:px-4 sm:text-sm"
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
