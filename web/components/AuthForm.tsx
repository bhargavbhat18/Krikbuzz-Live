'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { loginRequest, saveAuth, signupRequest } from '@/lib/auth';
import { AUTH_CHANGE_EVENT } from './SiteHeader';

type Props = {
  mode: 'login' | 'signup';
};

export function AuthForm({ mode }: Props) {
  const router = useRouter();
  const isSignup = mode === 'signup';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const auth = isSignup
        ? await signupRequest(name.trim(), email.trim(), password)
        : await loginRequest(email.trim(), password);
      saveAuth(auth);
      window.dispatchEvent(new Event(AUTH_CHANGE_EVENT));
      router.push('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="mx-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
      <h1 className="text-2xl font-bold text-slate-900">
        {isSignup ? 'Create your account' : 'Log in to Krikbuzz Live'}
      </h1>
      <p className="mt-1 text-sm text-slate-600">
        {isSignup
          ? 'Sign up as a fan to follow live cricket updates.'
          : 'Welcome back. Enter your email and password to continue.'}
      </p>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-900"
          >
            {error}
          </div>
        )}

        {isSignup && (
          <div className="space-y-1">
            <label htmlFor="name" className="block text-sm font-semibold text-slate-800">
              Full name
            </label>
            <input
              id="name"
              name="name"
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400"
            />
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="email" className="block text-sm font-semibold text-slate-800">
            Email address
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete={isSignup ? 'email' : 'username'}
            spellCheck={false}
            enterKeyHint="next"
            required
            maxLength={255}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="password" className="block text-sm font-semibold text-slate-800">
            Password
          </label>
          {isSignup && (
            <p id="password-hint" className="text-xs text-slate-600">
              Use at least 8 characters.
            </p>
          )}
          <div className="flex gap-2">
            <input
              id="password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              enterKeyHint="done"
              required
              minLength={isSignup ? 8 : 1}
              maxLength={72}
              aria-describedby={isSignup ? 'password-hint' : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-pressed={showPassword}
              className="min-h-[44px] shrink-0 rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100"
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="min-h-[44px] w-full rounded-lg bg-emerald-800 px-4 text-sm font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting
            ? isSignup
              ? 'Creating account...'
              : 'Logging in...'
            : isSignup
              ? 'Create account'
              : 'Log in'}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
        {isSignup ? (
          <>
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-emerald-800 underline hover:text-emerald-950">
              Log in
            </Link>
          </>
        ) : (
          <>
            New to Krikbuzz Live?{' '}
            <Link href="/signup" className="font-semibold text-emerald-800 underline hover:text-emerald-950">
              Create an account
            </Link>
          </>
        )}
      </p>
    </section>
  );
}
