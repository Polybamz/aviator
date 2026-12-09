import { useCallback, useEffect, useState } from 'react';
import { Crown, LogOut, Plane } from 'lucide-react';
import { AdminModal } from '../components/AdminModal.tsx';
import { ROUTES, navigate } from '../lib/router.ts';
import type { UserProfile } from '../types/game.ts';

/** Operator dashboard page (/admin). Requires an admin-scoped session. */
export function AdminPage() {
  const [admin, setAdmin] = useState<UserProfile | null>(null);

  const goToAdminLogin = useCallback((notice?: string) => {
    navigate(ROUTES.adminLogin, { replace: true, state: notice ? { notice } : undefined });
  }, []);

  const handleSessionExpired = useCallback(
    () => goToAdminLogin('Your admin session expired. Please sign in again.'),
    [goToAdminLogin]
  );

  useEffect(() => {
    let cancelled = false;
    fetch('/api/admin/auth/me', {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          goToAdminLogin();
          return;
        }
        const data = (await res.json()) as { user: UserProfile };
        setAdmin(data.user);
      })
      .catch(() => {
        if (!cancelled) goToAdminLogin('Could not reach the server. Please sign in again.');
      });
    return () => {
      cancelled = true;
    };
  }, [goToAdminLogin]);

  const handleLogout = async () => {
    try {
      await fetch('/api/admin/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
    } catch {
      // Navigate away regardless
    }
    goToAdminLogin('You have been signed out.');
  };

  if (!admin) {
    return (
      <div className="min-h-screen bg-[#05070a] flex items-center justify-center text-sm text-zinc-500">
        Verifying admin session...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#05070a] text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800/80 bg-[#0a0d14]/95 px-4 py-3">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-purple-600/20 border border-purple-500/40 text-purple-300">
              <Crown className="w-4 h-4" />
            </div>
            <div>
              <span className="font-black text-base block leading-tight">Operator Console</span>
              <span className="text-[11px] text-zinc-400">
                {admin.displayName} • {admin.email}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate(ROUTES.game)}
              className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700/80 text-xs font-bold text-zinc-300 hover:text-white flex items-center gap-1.5 transition"
            >
              <Plane className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Open Game</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-bold text-zinc-400 hover:text-red-400 hover:border-red-900 flex items-center gap-1.5 transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto p-3 sm:p-5">
        <AdminModal
          isOpen
          variant="page"
          onClose={() => navigate(ROUTES.game)}
          onAuthError={handleSessionExpired}
        />
      </main>
    </div>
  );
}
