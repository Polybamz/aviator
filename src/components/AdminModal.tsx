import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Flame,
  Gauge,
  Info,
  ListOrdered,
  Lock,
  Pin,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import type { AdminCrashControl, AdminPaymentLimits, RoundDoc } from '../types/game.ts';

interface AdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  authToken?: string | null;
  onRoundsUpdated?: () => void;
  onUserRefresh?: () => void;
}

interface AdminActiveRound extends RoundDoc {
  currentMultiplier: number;
  crashPoint: number;
  isManualOverride: boolean;
}

interface AdminUpcomingRound {
  roundId: string;
  nonce: number;
  status: RoundDoc['status'];
  bettingOpensAt: number;
  startTime: number;
  crashTime: number;
  crashPoint: number;
  isManualOverride: boolean;
}

interface AdminOverviewData {
  stats: {
    totalUsers: number;
    totalRounds: number;
    totalBetsPlaced: number;
    demoGGRCents: number;
    realGGRCents: number;
    houseEdge: number;
    growthRate: number;
  };
  crashControl: AdminCrashControl;
  paymentLimits: AdminPaymentLimits;
  usersSummary: Array<{
    uid: string;
    email: string;
    displayName: string;
    role: 'user' | 'admin';
    balance: number;
    dailyDepositLimit: number;
    dailyWithdrawLimit: number;
    hasCustomPaymentLimits: boolean;
  }>;
  serverTime: number;
  activeRound: AdminActiveRound | null;
  upcomingRounds: AdminUpcomingRound[];
  recentRoundsWithSecrets: (RoundDoc & {
    secret?: {
      roundId: string;
      serverSeed: string;
      crashPoint: number;
      nonce: number;
      isManualOverride?: boolean;
    };
  })[];
}

const PRESET_MULTIPLIERS = [1.0, 1.5, 2.0, 3.5, 5.0, 10.0, 25.0];

export const AdminModal: React.FC<AdminModalProps> = ({
  isOpen,
  onClose,
  authToken,
  onRoundsUpdated,
  onUserRefresh,
}) => {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [targetInput, setTargetInput] = useState<string>('2.50');
  const [globalDepositInput, setGlobalDepositInput] = useState<string>('1000.00');
  const [globalWithdrawInput, setGlobalWithdrawInput] = useState<string>('500.00');
  const [hasEditedGlobalLimits, setHasEditedGlobalLimits] = useState<boolean>(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userDepositInput, setUserDepositInput] = useState<string>('1000.00');
  const [userWithdrawInput, setUserWithdrawInput] = useState<string>('500.00');
  const [showGuide, setShowGuide] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const authHeaders = useCallback(
    (): Record<string, string> => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    }),
    [authToken]
  );

  const fetchAdminData = useCallback(
    async (showLoader = false) => {
      if (showLoader) {
        setIsInitialLoading(true);
        setLoadError(null);
      }
      try {
        const res = await fetch('/api/admin/overview', {
          credentials: 'include',
          headers: authHeaders(),
        });
        if (res.ok) {
          const json = (await res.json()) as AdminOverviewData;
          setData(json);
          setLoadError(null);
          if (!hasEditedGlobalLimits && json.paymentLimits) {
            setGlobalDepositInput((json.paymentLimits.dailyDepositLimitCents / 100).toFixed(2));
            setGlobalWithdrawInput((json.paymentLimits.dailyWithdrawLimitCents / 100).toFixed(2));
          }
        } else if (showLoader) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          setLoadError(errJson.error || `Unable to load operator console (HTTP ${res.status}).`);
        }
      } catch {
        if (showLoader) {
          setLoadError('Network error loading operator console.');
        }
      } finally {
        if (showLoader) setIsInitialLoading(false);
      }
    },
    [authHeaders, hasEditedGlobalLimits]
  );

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setHasEditedGlobalLimits(false);
    setEditingUserId(null);
    void fetchAdminData(true);
    const interval = setInterval(() => {
      void fetchAdminData(false);
    }, 1200);
    return () => clearInterval(interval);
  }, [isOpen, fetchAdminData]);

  const parsedTarget = Number.parseFloat(targetInput);
  const isTargetValid = Number.isFinite(parsedTarget) && parsedTarget >= 1.0 && parsedTarget <= 1000.0;

  const sendCrashControl = async (payload: {
    action:
      | 'set_mode'
      | 'set_current_round'
      | 'set_next_round'
      | 'queue_round'
      | 'set_round'
      | 'crash_now'
      | 'reset_round_auto'
      | 'clear_queue';
    mode?: 'auto' | 'manual';
    crashPoint?: number;
    roundId?: string;
    pin?: boolean;
  }) => {
    setIsSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/crash-control', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { success?: boolean; message?: string; error?: string };
      if (!res.ok) {
        setFeedback({ type: 'error', text: json.error || 'Failed to update crash control.' });
      } else {
        setFeedback({ type: 'success', text: json.message || 'Crash prediction updated.' });
        await fetchAdminData(false);
        if (onRoundsUpdated) onRoundsUpdated();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error communicating with server.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const sendPaymentLimits = async (payload: {
    action: 'set_global' | 'set_user' | 'reset_user';
    dailyDepositLimitCents?: number;
    dailyWithdrawLimitCents?: number;
    userId?: string;
  }) => {
    setIsSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/payment-limits', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { success?: boolean; message?: string; error?: string };
      if (!res.ok) {
        setFeedback({ type: 'error', text: json.error || 'Failed to update daily limits.' });
      } else {
        setFeedback({ type: 'success', text: json.message || 'Daily limits updated.' });
        setHasEditedGlobalLimits(false);
        setEditingUserId(null);
        await fetchAdminData(false);
        if (onUserRefresh) onUserRefresh();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Network error communicating with server.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const active = data?.activeRound ?? null;
  const control = data?.crashControl;
  const serverNow = data?.serverTime ?? Date.now();
  const isManualMode = control?.mode === 'manual';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl w-full max-w-5xl p-4 sm:p-6 shadow-2xl text-zinc-100 max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800 gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-black tracking-tight">
                Flight Operator & Crash Predictor
              </h2>
              <p className="text-xs text-zinc-400">
                Set manual crash multipliers, trigger instant crash, or leave on Provably Fair Auto
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowGuide(prev => !prev)}
              aria-expanded={showGuide}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
                showGuide
                  ? 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:text-white hover:border-zinc-600'
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">How It Works</span>
              {showGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void fetchAdminData(false)}
              className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
              title="Refresh telemetry"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {isInitialLoading && !data ? (
          <div className="py-12 text-center text-zinc-400 text-sm">
            Loading flight operator console...
          </div>
        ) : loadError && !data ? (
          <div className="py-10 text-center space-y-3">
            <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{loadError}</span>
            </div>
            <div>
              <button
                type="button"
                onClick={() => void fetchAdminData(true)}
                className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold transition cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : data ? (
          <div className="mt-5 space-y-5">
            {/* Collapsible Crash Predictor & Provably Fair HMAC Interaction Guide */}
            {showGuide && (
              <div className="bg-zinc-950 border border-sky-500/30 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-800">
                  <div className="flex items-center gap-2 font-bold text-sky-300 uppercase tracking-wider text-[11px]">
                    <Info className="w-4 h-4" />
                    <span>How Crash Predictor & Provably Fair HMAC Interact</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowGuide(false)}
                    className="text-zinc-400 hover:text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Hide Guide
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 leading-relaxed text-zinc-300">
                  <div className="p-3 rounded-lg bg-zinc-900/80 border border-zinc-800 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>1. Auto Mode (HMAC-SHA256)</span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      Each round commits <span className="font-mono text-zinc-200">SHA-256(serverSeed)</span> before
                      betting opens and derives the automatic crash multiplier from{' '}
                      <span className="font-mono text-zinc-200">HMAC-SHA256(serverSeed, nonce)</span> with a{' '}
                      {(data.stats.houseEdge * 100).toFixed(1)}% edge. Flight time follows{' '}
                      <span className="font-mono text-zinc-200">m(t) = e^(0.06t)</span>, and Auto rounds match
                      post-crash verification identically.
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-zinc-900/80 border border-zinc-800 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-amber-300">
                      <Flame className="w-4 h-4 shrink-0" />
                      <span>2. Live Overrides & Schedule Shift</span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      Setting a manual multiplier or clicking <strong className="text-zinc-200">Crash Plane Now</strong>{' '}
                      updates the active or queued round&apos;s <span className="font-mono text-zinc-200">crashPoint</span>{' '}
                      and <span className="font-mono text-zinc-200">crashTime</span> immediately, then realigns upcoming
                      scheduled rounds (<span className="font-mono text-zinc-200">+3s cooldown</span>) to prevent gaps.
                      Rounds marked <strong className="text-amber-300">Manual</strong> override the HMAC output unless
                      reverted via <strong className="text-zinc-200">Auto</strong>.
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-zinc-900/80 border border-zinc-800 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-sky-300">
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>3. Server Privacy & Settlement</span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      While a round is betting or flying, only the public{' '}
                      <span className="font-mono text-zinc-200">seedHash</span> is sent to players; the target crash
                      multiplier and unhashed seed stay server-side until crash. Auto-cashouts and manual cashouts
                      settle strictly against server time and the active target.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Feedback Banner */}
            {feedback && (
              <div
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                    : 'bg-red-950/60 border-red-500/40 text-red-300'
                }`}
              >
                <div className="flex items-center gap-2">
                  {feedback.type === 'success' ? (
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{feedback.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setFeedback(null)}
                  className="text-zinc-400 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Crash Predictor Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left: Live Round Telemetry + Crash Now */}
              <div className="lg:col-span-5 bg-zinc-950 border border-zinc-800 rounded-xl p-4 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-amber-400" />
                      Active Round Monitor
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                        isManualMode
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : active?.isManualOverride || data.upcomingRounds.some(r => r.isManualOverride)
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {isManualMode
                        ? 'Manual Mode'
                        : active?.isManualOverride || data.upcomingRounds.some(r => r.isManualOverride)
                        ? 'Auto + Override'
                        : 'Auto Mode'}
                    </span>
                  </div>

                  {active ? (
                    <div className="space-y-3">
                      <div className="flex items-baseline justify-between">
                        <div>
                          <div className="text-[11px] text-zinc-500 font-mono">
                            #{active.nonce} • {active.roundId}
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                                active.status === 'flying'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : active.status === 'betting'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-red-500/20 text-red-300'
                              }`}
                            >
                              {active.status}
                            </span>
                            <span className="text-xs text-zinc-400">
                              {active.status === 'betting'
                                ? `Takeoff in ${Math.max(0, (active.startTime - serverNow) / 1000).toFixed(1)}s`
                                : active.status === 'flying'
                                ? `Live at ${active.currentMultiplier.toFixed(2)}x`
                                : 'Cooldown before next round'}
                            </span>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] uppercase text-zinc-500 font-semibold">
                            Scheduled Crash
                          </div>
                          <div className="text-2xl font-black text-amber-400 font-mono">
                            {active.crashPoint.toFixed(2)}x
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-xs bg-zinc-900/90 border border-zinc-800 rounded-lg px-3 py-2">
                        <span className="text-zinc-400">
                          Source:{' '}
                          <strong className={active.isManualOverride ? 'text-amber-300' : 'text-emerald-300'}>
                            {active.isManualOverride ? 'Manual Override' : 'Provably Fair Auto'}
                          </strong>
                        </span>
                        <span className="text-zinc-400 font-mono">
                          {active.totalBets} bets • ${(active.totalWagered / 100).toFixed(2)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-500 py-4">Waiting for next round sync...</div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={isSubmitting || active?.status !== 'flying'}
                    onClick={() =>
                      void sendCrashControl({
                        action: 'crash_now',
                        roundId: active?.roundId,
                      })
                    }
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-black text-xs uppercase tracking-wide transition cursor-pointer"
                  >
                    <Flame className="w-4 h-4" />
                    Crash Plane Now
                  </button>

                  {active && active.isManualOverride && active.status !== 'crashed' && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'reset_round_auto',
                          roundId: active.roundId,
                        })
                      }
                      className="px-3 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Revert Auto
                    </button>
                  )}
                </div>
              </div>

              {/* Right: Mode Switch + Target Multiplier Controls */}
              <div className="lg:col-span-7 bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                    Crash Target Control
                  </span>
                  <div className="inline-flex rounded-lg bg-zinc-900 p-0.5 border border-zinc-800">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void sendCrashControl({ action: 'set_mode', mode: 'auto' })}
                      className={`px-3 py-1 rounded-md text-xs font-bold transition cursor-pointer ${
                        !isManualMode
                          ? 'bg-emerald-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Auto (Provably Fair)
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'set_mode',
                          mode: 'manual',
                          pin: false,
                        })
                      }
                      className={`px-3 py-1 rounded-md text-xs font-bold transition cursor-pointer ${
                        isManualMode
                          ? 'bg-amber-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Manual Prediction
                    </button>
                  </div>
                </div>

                {/* Multiplier Input & Presets */}
                <div className="space-y-2.5">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <input
                        type="number"
                        min={1.0}
                        max={1000.0}
                        step={0.01}
                        value={targetInput}
                        onChange={e => setTargetInput(e.target.value)}
                        aria-label="Target crash multiplier"
                        className="w-full px-3.5 py-2.5 pr-9 rounded-xl bg-zinc-900 border border-zinc-700 focus:border-amber-500 focus:outline-none text-white font-mono font-bold text-base"
                        placeholder="e.g. 2.50"
                      />
                      <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-zinc-400 font-bold text-sm">
                        x
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESET_MULTIPLIERS.map(preset => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTargetInput(preset.toFixed(2))}
                          className={`px-2.5 py-2 rounded-lg text-xs font-mono font-bold border transition cursor-pointer ${
                            Math.abs(parsedTarget - preset) < 0.001
                              ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                              : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-600'
                          }`}
                        >
                          {preset.toFixed(2)}x
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Primary Prediction Action Buttons */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isSubmitting || !isTargetValid || !active || active.status === 'crashed'}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'set_current_round',
                          crashPoint: parsedTarget,
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs transition cursor-pointer"
                    >
                      Set Current Round
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || !isTargetValid}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'set_next_round',
                          crashPoint: parsedTarget,
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs transition cursor-pointer"
                    >
                      Set Next Round
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || !isTargetValid}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'queue_round',
                          crashPoint: parsedTarget,
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-100 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <ListOrdered className="w-3.5 h-3.5" />
                      Add to Queue
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || !isTargetValid}
                      onClick={() =>
                        void sendCrashControl({
                          action: 'set_mode',
                          mode: 'manual',
                          crashPoint: parsedTarget,
                          pin: true,
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-purple-600/80 hover:bg-purple-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Pin className="w-3.5 h-3.5" />
                      Pin All Future
                    </button>
                  </div>
                </div>

                {/* Active Pin & Queue Bar */}
                {(control?.pinnedCrashPoint !== null || (control?.queuedCrashPoints?.length ?? 0) > 0) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {control?.pinnedCrashPoint !== null && control?.pinnedCrashPoint !== undefined && (
                        <span className="px-2 py-0.5 rounded bg-purple-500/20 border border-purple-500/40 text-purple-300 font-mono font-bold">
                          Pinned: {control.pinnedCrashPoint.toFixed(2)}x
                        </span>
                      )}
                      {control?.queuedCrashPoints.map((val, idx) => (
                        <span
                          key={`${val}-${idx}`}
                          className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-amber-300 font-mono"
                        >
                          #{idx + 1}: {val.toFixed(2)}x
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void sendCrashControl({ action: 'clear_queue' })}
                      className="text-[11px] font-bold text-zinc-400 hover:text-white underline cursor-pointer"
                    >
                      Reset Queue to Auto
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Upcoming Scheduled Rounds */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                  Upcoming Rounds Schedule
                </h3>
                <span className="text-[11px] text-zinc-500">
                  Edit individual future rounds or revert to Provably Fair Auto
                </span>
              </div>
              <div className="overflow-x-auto border border-zinc-800 rounded-xl bg-zinc-950">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-900/90 text-zinc-400 border-b border-zinc-800">
                    <tr>
                      <th className="p-2.5 font-semibold">Nonce</th>
                      <th className="p-2.5 font-semibold">Opens In</th>
                      <th className="p-2.5 font-semibold">Predicted Crash</th>
                      <th className="p-2.5 font-semibold">Mode</th>
                      <th className="p-2.5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono text-[11px]">
                    {data.upcomingRounds.map((r, idx) => {
                      const opensInSec = Math.max(0, Math.ceil((r.bettingOpensAt - serverNow) / 1000));
                      return (
                        <tr key={r.roundId} className="hover:bg-zinc-900/50">
                          <td className="p-2.5 text-zinc-200 font-bold">
                            #{r.nonce} {idx === 0 ? <span className="text-amber-400">(Next)</span> : ''}
                          </td>
                          <td className="p-2.5 text-zinc-400">{opensInSec}s</td>
                          <td className="p-2.5 font-black text-amber-400 text-xs">
                            {r.crashPoint.toFixed(2)}x
                          </td>
                          <td className="p-2.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                r.isManualOverride
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-emerald-500/15 text-emerald-300'
                              }`}
                            >
                              {r.isManualOverride ? 'Manual' : 'Auto'}
                            </span>
                          </td>
                          <td className="p-2.5 text-right space-x-1.5 font-sans">
                            <button
                              type="button"
                              disabled={isSubmitting || !isTargetValid}
                              onClick={() =>
                                void sendCrashControl({
                                  action: 'set_round',
                                  roundId: r.roundId,
                                  crashPoint: parsedTarget,
                                })
                              }
                              className="px-2 py-1 rounded bg-zinc-800 hover:bg-amber-600 text-zinc-200 hover:text-white font-bold text-[11px] transition cursor-pointer disabled:opacity-40"
                            >
                              Set {isTargetValid ? `${parsedTarget.toFixed(2)}x` : ''}
                            </button>
                            {r.isManualOverride && (
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() =>
                                  void sendCrashControl({
                                    action: 'reset_round_auto',
                                    roundId: r.roundId,
                                  })
                                }
                                className="px-2 py-1 rounded bg-zinc-800 hover:bg-emerald-600 text-zinc-300 hover:text-white font-bold text-[11px] transition cursor-pointer"
                              >
                                Auto
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {data.upcomingRounds.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-4 text-center text-zinc-500 font-sans">
                          No scheduled future rounds queued yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Daily Deposit & Withdrawal Limits (Admin Control) */}
            <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-emerald-400" />
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
                      Daily Deposit & Withdrawal Limits
                    </h3>
                    <p className="text-[11px] text-zinc-500">
                      Set platform-wide daily caps ($0 = paused) or override limits for specific players
                    </p>
                  </div>
                </div>
                {data.paymentLimits && (
                  <span className="text-[11px] font-mono text-zinc-400">
                    Global: ${(data.paymentLimits.dailyDepositLimitCents / 100).toFixed(2)} dep / $
                    {(data.paymentLimits.dailyWithdrawLimitCents / 100).toFixed(2)} wdr
                  </span>
                )}
              </div>

              {/* Global Defaults Row */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-semibold text-zinc-400 mb-1">
                    Global Daily Deposit Limit ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    step={1}
                    value={globalDepositInput}
                    onChange={e => {
                      setHasEditedGlobalLimits(true);
                      setGlobalDepositInput(e.target.value);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 focus:border-emerald-500 focus:outline-none text-white font-mono font-bold text-xs"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-semibold text-zinc-400 mb-1">
                    Global Daily Withdraw Limit ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    step={1}
                    value={globalWithdrawInput}
                    onChange={e => {
                      setHasEditedGlobalLimits(true);
                      setGlobalWithdrawInput(e.target.value);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 focus:border-blue-500 focus:outline-none text-white font-mono font-bold text-xs"
                  />
                </div>
                <div className="sm:col-span-4">
                  <button
                    type="button"
                    disabled={
                      isSubmitting ||
                      !Number.isFinite(Number.parseFloat(globalDepositInput)) ||
                      !Number.isFinite(Number.parseFloat(globalWithdrawInput)) ||
                      Number.parseFloat(globalDepositInput) < 0 ||
                      Number.parseFloat(globalWithdrawInput) < 0
                    }
                    onClick={() =>
                      void sendPaymentLimits({
                        action: 'set_global',
                        dailyDepositLimitCents: Math.round(Number.parseFloat(globalDepositInput) * 100),
                        dailyWithdrawLimitCents: Math.round(Number.parseFloat(globalWithdrawInput) * 100),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs transition cursor-pointer"
                  >
                    Save Global Daily Limits
                  </button>
                </div>
              </div>

              {/* Per-Player Custom Limits Table */}
              {data.usersSummary && data.usersSummary.length > 0 && (
                <div className="overflow-x-auto border border-zinc-800 rounded-xl bg-zinc-900/40">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-zinc-900 text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="p-2.5 font-semibold">Player</th>
                        <th className="p-2.5 font-semibold">Real Balance</th>
                        <th className="p-2.5 font-semibold">Deposit Cap/Day</th>
                        <th className="p-2.5 font-semibold">Withdraw Cap/Day</th>
                        <th className="p-2.5 font-semibold">Rule</th>
                        <th className="p-2.5 font-semibold text-right">Manage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/60 text-[11px]">
                      {data.usersSummary.map(u => {
                        const isEditing = editingUserId === u.uid;
                        return (
                          <tr key={u.uid} className="hover:bg-zinc-900/60">
                            <td className="p-2.5">
                              <div className="font-bold text-zinc-200">{u.displayName}</div>
                              <div className="text-[10px] text-zinc-500 font-mono">{u.email}</div>
                            </td>
                            <td className="p-2.5 font-mono text-zinc-300">
                              ${(u.balance / 100).toFixed(2)}
                            </td>
                            <td className="p-2.5 font-mono text-emerald-400 font-bold">
                              {isEditing ? (
                                <input
                                  type="number"
                                  min={0}
                                  max={1000000}
                                  step={1}
                                  value={userDepositInput}
                                  onChange={e => setUserDepositInput(e.target.value)}
                                  className="w-24 px-2 py-1 rounded bg-zinc-950 border border-zinc-700 text-white"
                                />
                              ) : (
                                `$${(u.dailyDepositLimit / 100).toFixed(2)}`
                              )}
                            </td>
                            <td className="p-2.5 font-mono text-blue-400 font-bold">
                              {isEditing ? (
                                <input
                                  type="number"
                                  min={0}
                                  max={1000000}
                                  step={1}
                                  value={userWithdrawInput}
                                  onChange={e => setUserWithdrawInput(e.target.value)}
                                  className="w-24 px-2 py-1 rounded bg-zinc-950 border border-zinc-700 text-white"
                                />
                              ) : (
                                `$${(u.dailyWithdrawLimit / 100).toFixed(2)}`
                              )}
                            </td>
                            <td className="p-2.5">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  u.hasCustomPaymentLimits
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-zinc-800 text-zinc-300'
                                }`}
                              >
                                {u.hasCustomPaymentLimits ? 'Custom' : 'Global'}
                              </span>
                            </td>
                            <td className="p-2.5 text-right space-x-1.5 whitespace-nowrap">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isSubmitting}
                                    onClick={() =>
                                      void sendPaymentLimits({
                                        action: 'set_user',
                                        userId: u.uid,
                                        dailyDepositLimitCents: Math.round(
                                          (Number.parseFloat(userDepositInput) || 0) * 100
                                        ),
                                        dailyWithdrawLimitCents: Math.round(
                                          (Number.parseFloat(userWithdrawInput) || 0) * 100
                                        ),
                                      })
                                    }
                                    className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingUserId(null)}
                                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingUserId(u.uid);
                                      setUserDepositInput((u.dailyDepositLimit / 100).toFixed(2));
                                      setUserWithdrawInput((u.dailyWithdrawLimit / 100).toFixed(2));
                                    }}
                                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold cursor-pointer"
                                  >
                                    Edit Limit
                                  </button>
                                  {u.hasCustomPaymentLimits && (
                                    <button
                                      type="button"
                                      disabled={isSubmitting}
                                      onClick={() =>
                                        void sendPaymentLimits({
                                          action: 'reset_user',
                                          userId: u.uid,
                                        })
                                      }
                                      className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-300 font-bold cursor-pointer"
                                    >
                                      Reset
                                    </button>
                                  )}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-xl">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase">Total Rounds</span>
                <div className="text-2xl font-black text-white mt-1">{data.stats.totalRounds}</div>
              </div>
              <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-xl">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase">Bets Processed</span>
                <div className="text-2xl font-black text-white mt-1">{data.stats.totalBetsPlaced}</div>
              </div>
              <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-xl">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase">Demo GGR</span>
                <div className="text-2xl font-black text-emerald-400 mt-1">
                  ${(data.stats.demoGGRCents / 100).toFixed(2)}
                </div>
              </div>
              <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-xl">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase">Config House Edge</span>
                <div className="text-2xl font-black text-amber-400 mt-1">
                  {(data.stats.houseEdge * 100).toFixed(1)}%
                </div>
              </div>
            </div>

            {/* Secret Inspection Table */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                  Recent Rounds & Audit Log
                </h3>
                <span className="text-[10px] text-zinc-500">Live Server Store</span>
              </div>
              <div className="max-h-60 overflow-y-auto border border-zinc-800 rounded-xl bg-zinc-950">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-900/90 text-zinc-400 border-b border-zinc-800 sticky top-0">
                    <tr>
                      <th className="p-2.5 font-semibold">Round ID</th>
                      <th className="p-2.5 font-semibold">Status</th>
                      <th className="p-2.5 font-semibold">Source</th>
                      <th className="p-2.5 font-semibold">Nonce</th>
                      <th className="p-2.5 font-semibold">Crash Point</th>
                      <th className="p-2.5 font-semibold">Server Seed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono text-[11px]">
                    {data.recentRoundsWithSecrets.map((r) => (
                      <tr key={r.roundId} className="hover:bg-zinc-900/50">
                        <td className="p-2.5 text-zinc-300">{r.roundId}</td>
                        <td className="p-2.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-bold ${
                              r.status === 'crashed'
                                ? 'bg-red-950 text-red-400'
                                : r.status === 'flying'
                                ? 'bg-amber-950 text-amber-400'
                                : 'bg-emerald-950 text-emerald-400'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="p-2.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-bold ${
                              r.secret?.isManualOverride
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-zinc-800 text-zinc-300'
                            }`}
                          >
                            {r.secret?.isManualOverride ? 'Manual' : 'Auto'}
                          </span>
                        </td>
                        <td className="p-2.5 text-zinc-400">{r.nonce}</td>
                        <td className="p-2.5 font-bold text-amber-400">
                          {r.secret ? `${r.secret.crashPoint.toFixed(2)}x` : '-'}
                        </td>
                        <td className="p-2.5 text-zinc-500 truncate max-w-[140px]">
                          {r.secret?.serverSeed ? `${r.secret.serverSeed.slice(0, 16)}...` : 'Pending crash'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
