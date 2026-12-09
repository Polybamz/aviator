import React, { useEffect, useState } from 'react';
import { Crown, Lock, Mail, LogIn, ArrowLeft } from 'lucide-react';
import { ROUTES, getNavNotice, navigate } from '../lib/router.ts';

/** Admin sign in page (/admin/login). Issues a separate, short-lived admin session. */
export function AdminLoginPage() {
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice] = useState<string | null>(() => getNavNotice());

  // Already holding a valid admin session? Go straight to the dashboard.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/admin/auth/me', {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) navigate(ROUTES.admin, { replace: true });
        else setChecking(false);
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Admin sign in failed.');
      setPassword('');
      navigate(ROUTES.admin, { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Admin sign in failed.');
    } finally {
      setIsLoading(false);
    }
  };

  if (checking) {
    return <div className="min-h-screen bg-[#05070a]" />;
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[#05070a] text-zinc-100">
      <div className="bg-zinc-900 border border-purple-700/50 rounded-3xl w-full max-w-sm p-6 sm:p-7 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-2xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center text-purple-300">
            <Crown className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-black tracking-tight">Operator Sign In</h1>
            <p className="text-xs text-zinc-400">Administrator access only</p>
          </div>
        </div>

        {notice && !error && (
          <div className="mb-4 p-3 bg-amber-950/50 border border-amber-600/40 rounded-xl text-amber-200 text-xs">
            {notice}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div>
            <label htmlFor="admin-email" className="block text-zinc-400 font-semibold mb-1">
              Admin Email
            </label>
            <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-purple-500 transition">
              <Mail className="w-4 h-4 text-zinc-500 mr-2" />
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full py-2.5 bg-transparent text-zinc-100 outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="admin-password" className="block text-zinc-400 font-semibold mb-1">
              Password
            </label>
            <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-purple-500 transition">
              <Lock className="w-4 h-4 text-zinc-500 mr-2" />
              <input
                id="admin-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full py-2.5 bg-transparent text-zinc-100 outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-950/60 border border-red-800 rounded-xl text-red-300">{error}</div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 rounded-xl bg-purple-600 hover:bg-purple-500 font-bold text-white text-sm transition disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <LogIn className="w-4 h-4" />
            <span>{isLoading ? 'Verifying...' : 'Sign In to Operator Console'}</span>
          </button>
        </form>

        <button
          type="button"
          onClick={() => navigate(ROUTES.game)}
          className="mt-5 w-full text-xs text-zinc-400 hover:text-white flex items-center justify-center gap-1.5 transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to game
        </button>
      </div>
    </div>
  );
}
