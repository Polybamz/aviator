import React, { useState, useEffect, useRef } from 'react';
import confetti from 'canvas-confetti';
import { sound } from '../lib/sound.ts';
import type { BetDoc, RoundDoc } from '../types/game.ts';
import { currencyConfig, formatMoney, parseAmountInput, toInputValue } from '../lib/currency.ts';

interface BetPanelProps {
  panelIndex: 1 | 2;
  currentRound: RoundDoc | null;
  userBalance: number; // minor units of `currency`
  currency: string;
  currentMultiplier: number;
  userId: string;
  isAuthenticated: boolean;
  isRealMoney: boolean;
  onRequireAuth: () => void;
  onPlaceBet: (panelIndex: 1 | 2, amountCents: number, autoCashout?: number) => Promise<BetDoc | null>;
  onCashout: (betId: string) => Promise<boolean>;
  activeBet: BetDoc | null;
}

export const BetPanel: React.FC<BetPanelProps> = ({
  panelIndex,
  currentRound,
  userBalance,
  currency,
  currentMultiplier,
  userId: _userId,
  isAuthenticated,
  isRealMoney,
  onRequireAuth,
  onPlaceBet,
  onCashout,
  activeBet,
}) => {
  const cfg = currencyConfig(currency);
  const money = (minor: number) => formatMoney(minor, cfg.code);
  const [amountStr, setAmountStr] = useState<string>(() => toInputValue(cfg.quickBets[0], cfg.code)); // major units
  const [autoCashoutEnabled, setAutoCashoutEnabled] = useState<boolean>(false);
  const [autoCashoutStr, setAutoCashoutStr] = useState<string>('2.00');
  const [autoBetEnabled, setAutoBetEnabled] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const autoBetTriggeredRef = useRef<string | null>(null);

  // Reset the stake when the account currency changes (e.g. $1.00 -> 500 FCFA)
  const lastCurrencyRef = useRef(cfg.code);
  useEffect(() => {
    if (lastCurrencyRef.current === cfg.code) return;
    lastCurrencyRef.current = cfg.code;
    setAmountStr(toInputValue(cfg.quickBets[0], cfg.code));
    setAutoBetEnabled(false);
  }, [cfg.code, cfg.quickBets]);

  const amountCents = parseAmountInput(amountStr, cfg.code); // minor units
  const autoCashoutVal = autoCashoutEnabled ? parseFloat(autoCashoutStr) || 2.0 : undefined;

  // Auto-Bet Logic: when current round enters 'betting' phase, auto-place if authenticated & enabled
  useEffect(() => {
    if (!isAuthenticated || !autoBetEnabled || !currentRound || currentRound.status !== 'betting') return;
    if (activeBet || isSubmitting) return;

    // Prevent duplicate triggers for the same round
    if (autoBetTriggeredRef.current === currentRound.roundId) return;

    if (userBalance >= amountCents && amountCents >= cfg.minBet && amountCents <= cfg.maxBet) {
      autoBetTriggeredRef.current = currentRound.roundId;
      handlePlaceBet();
    }
  }, [isAuthenticated, currentRound?.status, currentRound?.roundId, autoBetEnabled, activeBet, isSubmitting, userBalance, amountCents]);

  const handlePlaceBet = async () => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    if (amountCents < cfg.minBet) {
      setFeedback(`Min bet is ${money(cfg.minBet)}`);
      return;
    }
    if (amountCents > cfg.maxBet) {
      setFeedback(`Max bet is ${money(cfg.maxBet)}`);
      return;
    }
    if (amountCents > userBalance) {
      setFeedback(isRealMoney ? 'Insufficient Real Cash balance. Please deposit via MoMo/OM.' : 'Insufficient demo credits. Please top up.');
      return;
    }
    if (!currentRound || currentRound.status !== 'betting') {
      setFeedback('Betting window closed');
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);
    sound.playTick();

    try {
      const bet = await onPlaceBet(panelIndex, amountCents, autoCashoutVal);
      if (bet) {
        setFeedback(null);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to place bet';
      setFeedback(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCashout = async () => {
    if (!activeBet || activeBet.status !== 'placed') return;

    setIsSubmitting(true);
    try {
      const success = await onCashout(activeBet.betId);
      if (success) {
        sound.playCashoutWin();
        try {
          confetti({
            particleCount: 50,
            spread: 60,
            origin: { y: 0.8 },
          });
        } catch {
          // ignore
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cash out error';
      setFeedback(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Quick Amount Adjusters
  // All in minor units, clamped to the currency's bet range
  const clampBet = (minor: number) => Math.min(cfg.maxBet, Math.max(cfg.minBet, Math.round(minor)));

  const adjustAmount = (direction: 1 | -1) => {
    sound.playTick();
    const current = amountCents || cfg.quickBets[0];
    setAmountStr(toInputValue(clampBet(current + direction * cfg.betStep), cfg.code));
  };

  const multiplyAmount = (factor: number) => {
    sound.playTick();
    const current = amountCents || cfg.quickBets[0];
    setAmountStr(toInputValue(clampBet(current * factor), cfg.code));
  };

  const setFixedAmount = (minor: number) => {
    sound.playTick();
    setAmountStr(toInputValue(minor, cfg.code));
  };

  const shortLabel = (minor: number) =>
    cfg.decimals === 0 ? minor.toLocaleString('fr-FR') : `${cfg.symbol}${minor / 100}`;

  const currentWinAmountCents = activeBet ? Math.floor(activeBet.amount * currentMultiplier) : 0;
  const isFlying = currentRound?.status === 'flying';
  const isBetting = currentRound?.status === 'betting';
  const isCrashed = currentRound?.status === 'crashed';

  return (
    <div className="flex-1 min-w-0 bg-zinc-900/90 border border-zinc-800/80 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col gap-2 sm:gap-3 shadow-xl backdrop-blur-md">
      {/* Panel Header & Auto-Bet Toggle */}
      <div className="flex items-center justify-between text-xs text-zinc-400 border-b border-zinc-800/60 pb-1.5 sm:pb-2">
        <span className="font-bold tracking-wider uppercase text-zinc-300 flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs truncate">
          <span className="w-2 h-2 rounded-full bg-red-500 shrink-0"></span>
          <span className="hidden xs:inline">Bet Panel</span> #{panelIndex}
        </span>
        <div className="flex items-center gap-1.5 sm:gap-4 shrink-0">
          <label className="flex items-center gap-1 sm:gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isAuthenticated && autoBetEnabled}
              onChange={(e) => {
                if (!isAuthenticated) {
                  onRequireAuth();
                  return;
                }
                setAutoBetEnabled(e.target.checked);
              }}
              className="accent-red-500 w-3.5 h-3.5 rounded cursor-pointer"
            />
            <span className={`text-[10px] sm:text-xs ${isAuthenticated && autoBetEnabled ? 'text-red-400 font-bold' : 'text-zinc-400'}`}>
              Auto
            </span>
          </label>
        </div>
      </div>

      {/* Main Bet Controls Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-3 items-stretch select-none">
        {/* Left Column: Amount Input & Quick Presets */}
        <div className="flex flex-col gap-1.5 sm:gap-2">
          {/* Amount input with tactile step buttons */}
          <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-lg sm:rounded-xl overflow-hidden p-0.5 sm:p-1 focus-within:border-red-500 transition-colors">
            <button
              type="button"
              onClick={() => adjustAmount(-1)}
              disabled={!isAuthenticated}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-md sm:rounded-lg bg-zinc-800 hover:bg-zinc-700 active:scale-95 text-zinc-100 font-black text-base sm:text-xl flex items-center justify-center transition touch-manipulation cursor-pointer shrink-0 disabled:opacity-40"
            >
              -
            </button>
            <div className="flex-1 px-1 text-center min-w-0">
              {cfg.decimals === 2 && (
                <span className="text-zinc-500 text-xs sm:text-sm font-bold mr-0.5">{cfg.symbol}</span>
              )}
              <input
                type="number"
                inputMode={cfg.decimals === 0 ? 'numeric' : 'decimal'}
                step={cfg.decimals === 0 ? cfg.betStep : 0.1}
                min={toInputValue(cfg.minBet, cfg.code)}
                max={toInputValue(cfg.maxBet, cfg.code)}
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                disabled={!isAuthenticated || (activeBet !== null && activeBet.status === 'placed')}
                className="w-14 sm:w-20 text-center font-black text-sm sm:text-base text-white bg-transparent outline-none disabled:opacity-50"
              />
              {cfg.decimals === 0 && (
                <span className="text-zinc-500 text-[10px] sm:text-xs font-bold ml-0.5">{cfg.symbol}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => adjustAmount(1)}
              disabled={!isAuthenticated}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-md sm:rounded-lg bg-zinc-800 hover:bg-zinc-700 active:scale-95 text-zinc-100 font-black text-base sm:text-xl flex items-center justify-center transition touch-manipulation cursor-pointer shrink-0 disabled:opacity-40"
            >
              +
            </button>
          </div>

          {/* Quick preset buttons */}
          <div className="grid grid-cols-4 gap-1 text-[10px] sm:text-xs font-bold text-zinc-200">
            {cfg.quickBets.map((minor) => (
              <button
                key={minor}
                type="button"
                onClick={() => setFixedAmount(minor)}
                className="py-1.5 sm:py-1.5 rounded-md sm:rounded-lg bg-zinc-800/90 hover:bg-zinc-700 active:scale-95 transition touch-manipulation text-center"
              >
                {shortLabel(minor)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-1 text-[10px] sm:text-xs font-semibold text-zinc-300">
            <button
              type="button"
              onClick={() => multiplyAmount(0.5)}
              className="py-1 sm:py-1.5 rounded-md sm:rounded-lg bg-zinc-800/60 hover:bg-zinc-700/80 active:scale-95 transition touch-manipulation text-center"
            >
              1/2
            </button>
            <button
              type="button"
              onClick={() => multiplyAmount(2)}
              className="py-1 sm:py-1.5 rounded-md sm:rounded-lg bg-zinc-800/60 hover:bg-zinc-700/80 active:scale-95 transition touch-manipulation text-center"
            >
              2x
            </button>
          </div>
        </div>

        {/* Right Column: Dynamic Action Button */}
        <div className="flex flex-col">
          {/* Active Bet States */}
          {activeBet && activeBet.status === 'placed' && !isCrashed ? (
            isFlying ? (
              <button
                type="button"
                onClick={handleCashout}
                disabled={isSubmitting}
                className="w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl bg-gradient-to-r from-amber-500 via-orange-500 to-amber-500 hover:from-amber-400 hover:to-orange-400 text-zinc-950 font-black p-2 flex flex-col items-center justify-center shadow-lg shadow-amber-500/30 transition active:scale-[0.97] touch-manipulation animate-pulse cursor-pointer"
              >
                <span className="text-[10px] sm:text-xs uppercase tracking-wider font-black text-amber-950">
                  CASH OUT
                </span>
                <span className="text-lg sm:text-2xl font-black mt-0.5 tracking-tight">
                  {money(currentWinAmountCents)}
                </span>
                <span className="text-[10px] sm:text-xs font-extrabold text-amber-950/90">
                  @ {currentMultiplier.toFixed(2)}x
                </span>
              </button>
            ) : (
              <div className="w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl bg-zinc-800/90 border border-zinc-700/80 flex flex-col items-center justify-center p-2 text-center">
                <span className="text-[10px] sm:text-xs uppercase tracking-wider font-extrabold text-emerald-400">
                  PLACED ({money(activeBet.amount)})
                </span>
                <span className="text-[9px] sm:text-xs text-zinc-400 mt-0.5">Waiting take-off...</span>
              </div>
            )
          ) : activeBet && activeBet.status === 'cashed_out' ? (
            <div className="w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl bg-emerald-950/40 border border-emerald-500/40 flex flex-col items-center justify-center p-2 text-center">
              <span className="text-[10px] sm:text-xs font-bold uppercase text-emerald-400 tracking-wider">
                WON {money(activeBet.payoutAmount || 0)}
              </span>
              <span className="text-xs sm:text-sm font-black text-white mt-0.5">
                @{activeBet.cashedOutMultiplier?.toFixed(2)}x
              </span>
            </div>
          ) : activeBet && (activeBet.status === 'lost' || (activeBet.status === 'placed' && isCrashed)) ? (
            <div className="w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl bg-red-950/30 border border-red-500/30 flex flex-col items-center justify-center p-2 text-center">
              <span className="text-[10px] sm:text-xs font-bold uppercase text-red-400 tracking-wider">
                FLEW AWAY
              </span>
              <span className="text-[9px] sm:text-xs text-zinc-400 mt-0.5">-{money(activeBet.amount)}</span>
            </div>
          ) : !isAuthenticated ? (
            <button
              type="button"
              onClick={onRequireAuth}
              className="w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl font-black p-2 flex flex-col items-center justify-center shadow-lg transition active:scale-[0.97] touch-manipulation cursor-pointer bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white shadow-red-600/30 ring-2 ring-red-500/40"
            >
              <span className="text-sm sm:text-base font-black tracking-tight">
                LOGIN TO BET
              </span>
              <span className="text-[9px] sm:text-xs font-semibold opacity-90 mt-0.5">
                Auth Required
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePlaceBet}
              disabled={isSubmitting || !isBetting}
              className={`w-full h-full min-h-[68px] sm:min-h-[88px] rounded-xl font-black p-2 flex flex-col items-center justify-center shadow-lg transition active:scale-[0.97] touch-manipulation cursor-pointer ${
                isBetting
                  ? 'bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-400 hover:to-green-500 text-white shadow-emerald-500/25 ring-2 ring-emerald-400/30'
                  : 'bg-zinc-800 text-zinc-500 cursor-not-allowed border border-zinc-700/50'
              }`}
            >
              <span className="text-base sm:text-xl font-black">
                {isBetting ? 'BET' : isFlying ? 'WAIT' : isCrashed ? 'NEXT...' : 'BET'}
              </span>
              <span className="text-[10px] sm:text-xs font-bold opacity-90 mt-0.5">
                {money(amountCents)}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Auto Cash Out Options Row */}
      <div className="flex items-center justify-between text-[10px] sm:text-xs bg-zinc-950/80 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg sm:rounded-xl border border-zinc-800/80">
        <label className="flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isAuthenticated && autoCashoutEnabled}
            onChange={(e) => {
              if (!isAuthenticated) {
                onRequireAuth();
                return;
              }
              setAutoCashoutEnabled(e.target.checked);
            }}
            className="accent-amber-500 w-3 h-3 sm:w-3.5 sm:h-3.5 rounded cursor-pointer"
          />
          <span className={`text-[10px] sm:text-xs ${isAuthenticated && autoCashoutEnabled ? 'text-amber-400 font-bold' : 'text-zinc-400'}`}>
            Auto Cash
          </span>
        </label>

        <div className="flex items-center gap-1">
          <input
            type="number"
            step="0.1"
            min="1.05"
            max="1000"
            disabled={!isAuthenticated || !autoCashoutEnabled}
            value={autoCashoutStr}
            onChange={(e) => setAutoCashoutStr(e.target.value)}
            className={`w-12 sm:w-16 px-1 py-0.5 rounded text-center font-bold text-[10px] sm:text-xs outline-none border transition ${
              isAuthenticated && autoCashoutEnabled
                ? 'bg-zinc-900 border-amber-500/60 text-amber-300'
                : 'bg-zinc-900/50 border-zinc-800 text-zinc-600'
            }`}
          />
          <span className="text-zinc-500 font-bold text-[10px] sm:text-xs">x</span>
        </div>
      </div>

      {/* Error feedback */}
      {feedback && (
        <div className="text-xs text-red-400 bg-red-950/40 border border-red-800/50 rounded-lg p-2 text-center">
          {feedback}
        </div>
      )}
    </div>
  );
};
