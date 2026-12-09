import { useEffect, useState } from 'react';

/**
 * Minimal History API router (no dependency). Routes:
 *   /             game (player session required)
 *   /login        player sign in / sign up
 *   /admin/login  admin sign in (separate admin session)
 *   /admin        operator dashboard (admin session required)
 */
export const ROUTES = {
  game: '/',
  login: '/login',
  adminLogin: '/admin/login',
  admin: '/admin',
} as const;

const NAV_EVENT = 'aviator:navigate';

export interface NavState {
  notice?: string;
}

export function navigate(path: string, options: { replace?: boolean; state?: NavState } = {}): void {
  if (typeof window === 'undefined') return;
  const state = options.state ?? null;
  if (options.replace) {
    window.history.replaceState(state, '', path);
  } else {
    window.history.pushState(state, '', path);
  }
  window.dispatchEvent(new Event(NAV_EVENT));
}

/** Notice passed along with the last navigation (e.g. "session expired"). */
export function getNavNotice(): string | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as NavState | null;
  return state && typeof state.notice === 'string' ? state.notice : null;
}

function normalize(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

export function usePathname(): string {
  const [pathname, setPathname] = useState(() =>
    typeof window === 'undefined' ? '/' : normalize(window.location.pathname)
  );
  useEffect(() => {
    const update = () => setPathname(normalize(window.location.pathname));
    window.addEventListener('popstate', update);
    window.addEventListener(NAV_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAV_EVENT, update);
    };
  }, []);
  return pathname;
}
