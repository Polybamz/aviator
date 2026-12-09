import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Plane,
  Users,
  History as HistoryIcon,
  Wallet as WalletIcon,
  X,
} from 'lucide-react';
import { Navbar } from './components/Navbar.tsx';
import { RoundHistoryStrip } from './components/RoundHistoryStrip.tsx';
import { FlightCanvas } from './components/FlightCanvas.tsx';
import { BetPanel } from './components/BetPanel.tsx';
import { CompactAllBetsPanel } from './components/CompactAllBetsPanel.tsx';
import { LiveBetsPanel } from './components/LiveBetsPanel.tsx';
import { ProvablyFairModal } from './components/ProvablyFairModal.tsx';
import { WalletModal } from './components/WalletModal.tsx';
import { ROUTES, navigate } from './lib/router.ts';
import type {
  BetDoc,
  LedgerEntryDoc,
  RoundDoc,
  UserProfile,
} from './types/game.ts';

const PHASE_ORDER: Record<RoundDoc['status'], number> = {
  scheduled: 0,
  betting: 1,
  flying: 2,
  crashed: 3,
};

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  // Sign-in lives on its own page (/login); the game page sends players there when needed
  const goToLogin = useCallback((notice?: string) => {
    navigate(ROUTES.login, { state: notice ? { notice } : undefined });
  }, []);

  // Default mode is always 'demo' until user logs in and specifically switches to 'real'
  const [activePlayMode, setActivePlayMode] = useState<'real' | 'demo'>('demo');

  const [isMobileLiveBetsOpen, setIsMobileLiveBetsOpen] = useState<boolean>(false);

  // Invariant: Unauthenticated users are strictly locked to 'demo'
  const effectivePlayMode: 'real' | 'demo' = user ? activePlayMode : 'demo';

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('aviator_user_session');
    }
  }, []);

  useEffect(() => {
    if (!user && activePlayMode !== 'demo') {
      setActivePlayMode('demo');
    }
  }, [user, activePlayMode]);
  const [ledger, setLedger] = useState<LedgerEntryDoc[]>([]);
  const [myRecentBets, setMyRecentBets] = useState<BetDoc[]>([]);
  const [currentRound, setCurrentRound] = useState<RoundDoc | null>(null);
  const [history, setHistory] = useState<RoundDoc[]>([]);
  const [roundBets, setRoundBets] = useState<BetDoc[]>([]);

  // Time synchronization offset
  const [serverTimeOffset, setServerTimeOffset] = useState<number>(0);
  const [currentMultiplier, setCurrentMultiplier] = useState<number>(1.0);

  // Active bets for Panel 1 and Panel 2 in the current round
  const [panel1Bet, setPanel1Bet] = useState<BetDoc | null>(null);
  const [panel2Bet, setPanel2Bet] = useState<BetDoc | null>(null);

  // Modals
  const [isProvablyFairOpen, setIsProvablyFairOpen] = useState<boolean>(false);
  const [selectedRoundForVerify, setSelectedRoundForVerify] = useState<RoundDoc | null>(null);
  const [isWalletOpen, setIsWalletOpen] = useState<boolean>(false);
  const [realMoneyEnabled, setRealMoneyEnabled] = useState<boolean>(true);

  const lastRoundIdRef = useRef<string | null>(null);

  // Resilient fetch helper with timeout
  const safeFetch = async (url: string, options?: RequestInit, timeoutMs = 4000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // Sync server time offset
  const syncServerTime = useCallback(async () => {
    try {
      const clientSend = Date.now();
      const res = await safeFetch('/api/time');
      if (res && res.ok) {
        const clientRecv = Date.now();
        const data = await res.json();
        const latency = (clientRecv - clientSend) / 2;
        const offset = data.serverTime + latency - clientRecv;
        setServerTimeOffset(offset);
      }
    } catch {
      // Quiet retry on next cycle
    }
  }, []);

  const clearAuthSession = useCallback((notice?: string) => {
    setUser(null);
    setAuthToken(null);
    setLedger([]);
    setMyRecentBets([]);
    setPanel1Bet(null);
    setPanel2Bet(null);
    setActivePlayMode('demo');
    setIsWalletOpen(false);
    setIsProvablyFairOpen(false);
    setIsMobileLiveBetsOpen(false);
    goToLogin(notice);
  }, [goToLogin]);

  // Restore existing 7-day HttpOnly cookie session on initial load
  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      try {
        const res = await safeFetch('/api/user/profile', {
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!cancelled && res && res.ok) {
          const data = await res.json();
          if (data.user) setUser(data.user);
          if (data.token) setAuthToken(data.token);
          if (data.ledger) setLedger(data.ledger);
          if (data.recentBets) setMyRecentBets(data.recentBets);
          if (data.realMoneyEnabled !== undefined) setRealMoneyEnabled(data.realMoneyEnabled);
        } else if (!cancelled) {
          navigate(ROUTES.login, { replace: true });
        }
      } catch {
        if (!cancelled) navigate(ROUTES.login, { replace: true });
      }
    };
    restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch current user and ledger
  const fetchUserProfile = useCallback(async () => {
    if (!user) return;
    try {
      const res = await safeFetch('/api/user/profile', {
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
      });
      if (res && res.status === 401) {
        let message = 'Your session expired or could not be verified across servers. Please sign in again.';
        try {
          const errData = await res.json();
          if (errData?.error) {
            message = errData.error;
          }
        } catch {
          // Use default notice
        }
        clearAuthSession(message);
        return;
      }
      if (res && res.ok) {
        const data = await res.json();
        if (data.user) {
          setUser(data.user);
        }
        if (data.token) setAuthToken(data.token);
        if (data.ledger) setLedger(data.ledger);
        if (data.recentBets) setMyRecentBets(data.recentBets);
        if (data.realMoneyEnabled !== undefined) setRealMoneyEnabled(data.realMoneyEnabled);
      }
    } catch {
      // Quiet retry on next cycle
    }
  }, [user?.uid, authToken, clearAuthSession]);

  // Fetch rounds and active game state.
  // On serverless hosting, polls can come back out of order (slow instance, cold start), so a
  // response is applied only if it is newer than what is shown: never an older round, and never
  // an earlier phase of the same round (e.g. "betting" again after the plane took off).
  const gameStateSeqRef = useRef(0);
  const appliedGameStateSeqRef = useRef(0);
  const shownRoundRef = useRef<RoundDoc | null>(null);
  const fetchGameState = useCallback(async () => {
    const seq = ++gameStateSeqRef.current;
    try {
      const res = await safeFetch('/api/rounds/current');
      if (res && res.ok) {
        const data = await res.json();
        if (seq < appliedGameStateSeqRef.current) return; // a newer poll already answered
        if (data.currentRound) {
          const newRound: RoundDoc = data.currentRound;
          const shown = shownRoundRef.current;
          if (shown) {
            if (newRound.roundId !== shown.roundId && newRound.bettingOpensAt < shown.bettingOpensAt) return;
            if (newRound.roundId === shown.roundId && PHASE_ORDER[newRound.status] < PHASE_ORDER[shown.status]) return;
          }
          appliedGameStateSeqRef.current = seq;
          shownRoundRef.current = newRound;
          setCurrentRound(newRound);

          // Clear active panel bets when round changes
          if (lastRoundIdRef.current !== newRound.roundId) {
            lastRoundIdRef.current = newRound.roundId;
            setPanel1Bet(null);
            setPanel2Bet(null);
          }
        }
        if (data.history) {
          setHistory(data.history);
        }
      }
    } catch {
      // Quiet retry on next cycle
    }
  }, []);

  // Fetch bets for the active round
  const fetchRoundBets = useCallback(async () => {
    if (!currentRound) return;
    try {
      const res = await safeFetch(`/api/bets/round/${currentRound.roundId}`);
      if (res && res.ok) {
        const data = await res.json();
        if (Array.isArray(data.bets)) {
          const bets = data.bets as BetDoc[];
          // Show cashed-out winners first, then biggest stakes (like a live leaderboard)
          const sorted = [...bets].sort((a, b) => {
            const aWin = a.status === 'cashed_out' ? 1 : 0;
            const bWin = b.status === 'cashed_out' ? 1 : 0;
            if (aWin !== bWin) return bWin - aWin;
            return b.amount - a.amount;
          });
          setRoundBets(sorted);

          // The public feed has no userIds, so refresh our own panel bets by betId
          // (picks up server-side auto-cashouts and crash losses).
          const byId = new Map(bets.map((b) => [b.betId, b]));
          const merge = (prev: BetDoc | null) => {
            if (!prev) return prev;
            const fresh = byId.get(prev.betId);
            return fresh ? { ...prev, ...fresh, userId: prev.userId, roundId: prev.roundId } : prev;
          };
          setPanel1Bet(merge);
          setPanel2Bet(merge);
        }
      }
    } catch {
      // Quiet retry on next cycle
    }
  }, [currentRound?.roundId]);

  // Restore panel bets for the active round from the player's own recent bets
  // (e.g. after a page reload or signing in mid-round).
  useEffect(() => {
    if (!user || !currentRound) return;
    const mine = myRecentBets.filter((b) => b.roundId === currentRound.roundId);
    const p1 = mine.find((b) => b.panelIndex === 1);
    const p2 = mine.find((b) => b.panelIndex === 2);
    if (p1) setPanel1Bet((prev) => prev ?? p1);
    if (p2) setPanel2Bet((prev) => prev ?? p2);
  }, [user?.uid, currentRound?.roundId, myRecentBets]);

  // Public time & round state polling (independent of auth state)
  useEffect(() => {
    const initTimer = setTimeout(() => {
      syncServerTime();
      fetchGameState();
    }, 100);

    const intervalTime = setInterval(syncServerTime, 15000);
    // Fast poll so the crash is shown promptly (crash time is never sent to clients ahead of time)
    const intervalGame = setInterval(fetchGameState, 500);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        syncServerTime();
        fetchGameState();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimeout(initTimer);
      clearInterval(intervalTime);
      clearInterval(intervalGame);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [syncServerTime, fetchGameState]);

  // Round bets polling for the active round
  useEffect(() => {
    if (!currentRound?.roundId) return;
    void fetchRoundBets();
    const intervalBets = setInterval(fetchRoundBets, 1500);
    return () => clearInterval(intervalBets);
  }, [currentRound?.roundId, fetchRoundBets]);

  // The server's "flying" status only arrives with the next poll, which can lag on serverless
  // hosting. Switch to "flying" locally at the exact takeoff time so betting closes with the plane.
  const [phaseTick, setPhaseTick] = useState(0);
  useEffect(() => {
    if (currentRound?.status !== 'betting') return;
    const msLeft = currentRound.bettingClosesAt - (Date.now() + serverTimeOffset);
    if (msLeft <= 0) return;
    const timer = setTimeout(() => setPhaseTick((t) => t + 1), msLeft + 5);
    return () => clearTimeout(timer);
  }, [currentRound?.roundId, currentRound?.status, currentRound?.bettingClosesAt, serverTimeOffset]);

  const displayRound = useMemo<RoundDoc | null>(() => {
    if (
      currentRound &&
      currentRound.status === 'betting' &&
      Date.now() + serverTimeOffset >= currentRound.bettingClosesAt
    ) {
      return { ...currentRound, status: 'flying' };
    }
    return currentRound;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentRound, serverTimeOffset, phaseTick]);

  // When the round crashes, pull the settled bets and balance right away
  useEffect(() => {
    if (currentRound?.status !== 'crashed') return;
    void fetchRoundBets();
    if (user) void fetchUserProfile();
  }, [currentRound?.status, currentRound?.roundId]);

  // Authenticated profile sync (delayed slightly after auth so initial user state isn't raced)
  useEffect(() => {
    if (!user) return;
    // Load ledger and recent bets shortly after sign-in (brief delay lets KV writes settle)
    const syncTimer = setTimeout(() => {
      fetchUserProfile();
    }, 600);
    const intervalProfile = setInterval(fetchUserProfile, 15000);
    return () => {
      clearTimeout(syncTimer);
      clearInterval(intervalProfile);
    };
  }, [user?.uid, fetchUserProfile]);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
      });
    } catch {
      // Ignore network error during logout cleanup
    }
    clearAuthSession();
  };

  // Place Bet Handler
  const handlePlaceBet = async (
    panelIndex: 1 | 2,
    amountCents: number,
    autoCashout?: number
  ): Promise<BetDoc | null> => {
    if (!user) {
      goToLogin();
      return null;
    }
    if (!currentRound) throw new Error('No active round');

    const idempotencyKey = `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const isDemoBet = effectivePlayMode === 'demo';

    const res = await fetch('/api/bets/place', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({
        roundId: currentRound.roundId,
        panelIndex,
        amountCents,
        autoCashout,
        idempotencyKey,
        isDemo: isDemoBet,
      }),
    });

    if (res.status === 401) {
      clearAuthSession();
      throw new Error('Session expired. Please sign in again.');
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to place bet');
    }

    if (panelIndex === 1) setPanel1Bet(data.bet);
    if (panelIndex === 2) setPanel2Bet(data.bet);

    fetchUserProfile();
    fetchRoundBets();
    return data.bet;
  };

  // Cash Out Handler
  const handleCashout = async (betId: string): Promise<boolean> => {
    if (!user) {
      goToLogin();
      return false;
    }

    const res = await fetch('/api/bets/cashout', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({
        betId,
      }),
    });

    if (res.status === 401) {
      clearAuthSession();
      throw new Error('Session expired. Please sign in again.');
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Cash out failed');
    }

    if (panel1Bet?.betId === betId) {
      setPanel1Bet((prev) =>
        prev
          ? {
              ...prev,
              status: 'cashed_out',
              cashedOutMultiplier: data.multiplier,
              payoutAmount: data.payoutAmount,
            }
          : null
      );
    }
    if (panel2Bet?.betId === betId) {
      setPanel2Bet((prev) =>
        prev
          ? {
              ...prev,
              status: 'cashed_out',
              cashedOutMultiplier: data.multiplier,
              payoutAmount: data.payoutAmount,
            }
          : null
      );
    }

    fetchUserProfile();
    fetchRoundBets();
    return true;
  };

  // Demo Top-Up Handler
  const handleTopUpDemo = async () => {
    if (!user) {
      goToLogin();
      return;
    }
    const res = await fetch('/api/wallet/topup', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    });

    if (res.status === 401) {
      clearAuthSession();
      throw new Error('Session expired. Please sign in again.');
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Top-up failed');
    }

    fetchUserProfile();
  };

  const handleSelectHistoryRound = (round: RoundDoc) => {
    if (!user) {
      goToLogin();
      return;
    }
    setSelectedRoundForVerify(round);
    setIsProvablyFairOpen(true);
  };

  const activeBalanceCents = user
    ? effectivePlayMode === 'real'
      ? user.balance
      : user.demoBalance
    : 0;

  const handleTogglePlayMode = (mode: 'real' | 'demo') => {
    if (!user) {
      goToLogin();
      return;
    }
    setActivePlayMode(mode);
  };

  return (
    <div className="min-h-screen bg-[#05070a] text-zinc-100 flex flex-col font-sans selection:bg-red-500 selection:text-white">
      {/* Top Navigation */}
      <Navbar
        user={user}
        activePlayMode={effectivePlayMode}
        onTogglePlayMode={handleTogglePlayMode}
        onOpenWallet={() => {
          if (!user) {
            goToLogin();
          } else {
            setIsWalletOpen(true);
          }
        }}
        onOpenProvablyFair={() => {
          if (!user) {
            goToLogin();
            return;
          }
          setSelectedRoundForVerify(null);
          setIsProvablyFairOpen(true);
        }}
        onOpenAdmin={() => navigate(ROUTES.admin)}
        onOpenAuth={() => goToLogin()}
        onLogout={handleLogout}
      />

      {/* Main Game Arena (locked when unauthenticated) */}
      <main
        className={`flex-1 max-w-7xl w-full mx-auto p-3 sm:p-5 flex flex-col gap-4 transition ${
          !user ? 'pointer-events-none select-none opacity-35 blur-[2px]' : ''
        }`}
      >
        {/* Unauthenticated Quick Banner */}
        {!user && (
          <div className="p-3.5 bg-gradient-to-r from-red-950/80 via-zinc-900 to-zinc-900 border border-red-500/40 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xl">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-red-600/20 text-red-500">
                <Plane className="w-5 h-5" />
              </div>
              <div>
                <span className="font-black text-white text-sm block">
                  Create Account to Deposit & Play for Real or Demo Cash
                </span>
                <span className="text-xs text-zinc-400">
                  Instant MTN MoMo, Orange Money (OM), and Crypto deposits with 100% Provably Fair crash algorithm.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => goToLogin()}
              className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-xs shadow-md shadow-red-600/30 whitespace-nowrap transition active:scale-98"
            >
              Sign Up Now
            </button>
          </div>
        )}

        {/* Past Rounds Multiplier Strip */}
        <RoundHistoryStrip
          history={history}
          onSelectRound={handleSelectHistoryRound}
        />

        {/* Core Layout: Canvas + Bet Panels on Left, Live Bets on Right */}
        <div className="flex flex-col lg:flex-row gap-4 items-stretch pb-16 sm:pb-0">
          {/* Main Flight Canvas and Betting Controls */}
          <div className="flex-1 flex flex-col gap-3 sm:gap-4">
            {/* Animated 60fps Canvas */}
            <FlightCanvas
              currentRound={displayRound}
              serverTimeOffset={serverTimeOffset}
              onMultiplierTick={setCurrentMultiplier}
            />

            {/* Row Layout: Bet Panel #1 on left, All Bets (Mobile) or Bet Panel #2 (Desktop) on right */}
            <div className="flex flex-row gap-2 sm:gap-4 items-stretch">
              {/* Slot 1: Bet Panel #1 (Visible on all devices) */}
              <div className="flex-1 min-w-0">
                <BetPanel
                  panelIndex={1}
                  currentRound={displayRound}
                  userBalance={activeBalanceCents}
                  currency={user?.currency || 'USD'}
                  currentMultiplier={currentMultiplier}
                  userId={user?.uid || ''}
                  isAuthenticated={user !== null}
                  isRealMoney={effectivePlayMode === 'real'}
                  onRequireAuth={() => goToLogin()}
                  onPlaceBet={handlePlaceBet}
                  onCashout={handleCashout}
                  activeBet={panel1Bet}
                />
              </div>

              {/* Slot 2: On Mobile, display ALL BETS; on Desktop, display Bet Panel #2 */}
              <div className="flex-1 min-w-0">
                {/* Mobile View (< sm): ALL BETS Display */}
                <div className="block sm:hidden h-full">
                  <CompactAllBetsPanel
                    currentRoundBets={roundBets}
                    myRecentBets={myRecentBets}
                    viewerCurrency={user?.currency || 'USD'}
                    isAuthenticated={user !== null}
                    onRequireAuth={() => goToLogin()}
                  />
                </div>

                {/* Desktop / Tablet View (>= sm): Bet Panel #2 */}
                <div className="hidden sm:block h-full">
                  <BetPanel
                    panelIndex={2}
                    currentRound={displayRound}
                    userBalance={activeBalanceCents}
                    currency={user?.currency || 'USD'}
                    currentMultiplier={currentMultiplier}
                    userId={user?.uid || ''}
                    isAuthenticated={user !== null}
                    isRealMoney={effectivePlayMode === 'real'}
                    onRequireAuth={() => goToLogin()}
                    onPlaceBet={handlePlaceBet}
                    onCashout={handleCashout}
                    activeBet={panel2Bet}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Multiplayer Activity & My Bets Panel */}
          <div className="hidden lg:block">
            <LiveBetsPanel
              currentRoundBets={roundBets}
              myRecentBets={myRecentBets}
              viewerCurrency={user?.currency || 'USD'}
              currentMultiplier={currentMultiplier}
              isAuthenticated={user !== null}
              onRequireAuth={() => goToLogin()}
            />
          </div>
        </div>
      </main>

      {/* Mobile Bottom Sheet for Live Bets & My Bets */}
      {user && isMobileLiveBetsOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="w-full bg-zinc-900 border-t border-zinc-700/80 rounded-t-3xl p-4 shadow-2xl flex flex-col max-h-[82vh] overflow-hidden pb-safe animate-in slide-in-from-bottom duration-250">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-400" />
                <span className="font-black text-white text-base">Multiplayer Activity</span>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileLiveBetsOpen(false)}
                className="p-1.5 rounded-xl bg-zinc-800 text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto mt-2">
              <LiveBetsPanel
                currentRoundBets={roundBets}
                myRecentBets={myRecentBets}
                viewerCurrency={user?.currency || 'USD'}
                currentMultiplier={currentMultiplier}
                isAuthenticated={user !== null}
                onRequireAuth={() => goToLogin()}
              />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Thumb Navigation Bar */}
      <nav
        className={`sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0a0d14]/95 border-t border-zinc-800/80 backdrop-blur-md px-3 py-1.5 pb-safe select-none ${
          !user ? 'pointer-events-none opacity-40' : ''
        }`}
      >
        <div className="grid grid-cols-4 items-center text-center">
          <button
            type="button"
            onClick={() => {
              setIsMobileLiveBetsOpen(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex flex-col items-center justify-center py-1 text-red-500 active:scale-95 transition cursor-pointer"
          >
            <Plane className="w-4 h-4" />
            <span className="text-[10px] font-bold mt-0.5">Game</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!user) goToLogin();
              else setIsMobileLiveBetsOpen(true);
            }}
            className="flex flex-col items-center justify-center py-1 text-zinc-400 hover:text-zinc-200 active:scale-95 transition relative cursor-pointer"
          >
            <Users className="w-4 h-4" />
            <span className="text-[10px] font-bold mt-0.5">Live Bets</span>
            {roundBets.length > 0 && (
              <span className="absolute top-0 right-4 w-4 h-4 rounded-full bg-red-600 text-white text-[9px] font-black flex items-center justify-center">
                {roundBets.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              if (!user) {
                goToLogin();
              } else {
                setIsMobileLiveBetsOpen(true);
              }
            }}
            className="flex flex-col items-center justify-center py-1 text-zinc-400 hover:text-zinc-200 active:scale-95 transition cursor-pointer"
          >
            <HistoryIcon className="w-4 h-4" />
            <span className="text-[10px] font-bold mt-0.5">My Bets</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!user) goToLogin();
              else setIsWalletOpen(true);
            }}
            className="flex flex-col items-center justify-center py-1 text-emerald-400 active:scale-95 transition cursor-pointer"
          >
            <WalletIcon className="w-4 h-4" />
            <span className="text-[10px] font-bold mt-0.5">Cashier</span>
          </button>
        </div>
      </nav>

      {/* Footer Info */}
      <footer className="border-t border-zinc-900 py-4 px-6 text-center text-[11px] text-zinc-500 hidden sm:block">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            Aviator Crash • MTN MoMo & Orange Money (OM) • Crypto • 100% Provably Fair HMAC-SHA256 • 18+ Play Responsibly
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  goToLogin();
                  return;
                }
                setSelectedRoundForVerify(null);
                setIsProvablyFairOpen(true);
              }}
              className="hover:text-zinc-300 transition"
            >
              Verify Fairness
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) goToLogin();
                else setIsWalletOpen(true);
              }}
              className="hover:text-zinc-300 transition"
            >
              Cashier & Ledger
            </button>
          </div>
        </div>
      </footer>

      {/* Modals */}
      {user && (
        <WalletModal
          isOpen={isWalletOpen}
          onClose={() => setIsWalletOpen(false)}
          user={user}
          authToken={authToken}
          ledger={ledger}
          onTopUpDemo={handleTopUpDemo}
          onRefreshUser={fetchUserProfile}
          realMoneyEnabled={realMoneyEnabled}
        />
      )}

      {user && (
        <ProvablyFairModal
          isOpen={isProvablyFairOpen}
          onClose={() => setIsProvablyFairOpen(false)}
          selectedRound={selectedRoundForVerify}
        />
      )}
    </div>
  );
}
