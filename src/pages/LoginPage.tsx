import { useEffect, useState } from 'react';
import { AuthModal } from '../components/AuthModal.tsx';
import { ROUTES, getNavNotice, navigate } from '../lib/router.ts';

/** Player sign in / sign up page (/login). Signed-in players are sent straight to the game. */
export function LoginPage() {
  const [checking, setChecking] = useState(true);
  const [notice] = useState<string | null>(() => getNavNotice());

  useEffect(() => {
    let cancelled = false;
    fetch('/api/user/profile', {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) navigate(ROUTES.game, { replace: true });
        else setChecking(false);
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (checking) {
    return <div className="min-h-screen bg-[#05070a]" />;
  }

  return (
    <AuthModal
      isOpen
      variant="page"
      canDismiss={false}
      notice={notice}
      onAuthSuccess={() => navigate(ROUTES.game, { replace: true })}
    />
  );
}
