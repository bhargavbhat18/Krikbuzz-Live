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
    <section className="glass-card mx-auto w-full max-w-md rounded-3xl p-5 text-emerald-50 sm:p-6">
      <h1 className="text-2xl font-bold text-white">
        {isSignup ? 'Create your account' : 'Log in to Krikbuzz Live'}
      </h1>
      <p className="mt-1 text-sm text-emerald-100/85">
        {isSignup
          ? 'Sign up as a fan to follow live cricket updates.'
          : 'Welcome back. Enter your email and password to continue.'}
      </p>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-300/40 bg-rose-500/20 px-3 py-2.5 text-sm text-rose-50"
          >
            {error}
          </div>
        )}

        {isSignup && (
          <div className="space-y-1">
            <label htmlFor="name" className="block text-sm font-semibold text-emerald-100">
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
              className="glass-input min-h-[44px] w-full rounded-xl px-3.5 text-base"
            />
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="email" className="block text-sm font-semibold text-emerald-100">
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
            className="glass-input min-h-[44px] w-full rounded-xl px-3.5 text-base"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="password" className="block text-sm font-semibold text-emerald-100">
            Password
          </label>
          {isSignup && (
            <p id="password-hint" className="text-xs text-emerald-200/80">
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
              className="glass-input min-h-[44px] min-w-0 flex-1 rounded-xl px-3.5 text-base"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-pressed={showPassword}
              className="glass-btn min-h-[44px] shrink-0 rounded-xl px-3.5 text-xs font-semibold"
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="glass-btn-primary min-h-[46px] w-full rounded-full px-4 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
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

      <p className="mt-5 text-center text-sm text-emerald-100/85">
        {isSignup ? (
          <>
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-emerald-300 underline hover:text-white">
              Log in
            </Link>
          </>
        ) : (
          <>
            New to Krikbuzz Live?{' '}
            <Link href="/signup" className="font-semibold text-emerald-300 underline hover:text-white">
              Create an account
            </Link>
          </>
        )}
      </p>
    </section>
  );
}
