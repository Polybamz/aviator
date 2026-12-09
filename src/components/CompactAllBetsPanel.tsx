import React, { useState } from 'react';
import { Users, TrendingUp } from 'lucide-react';
import type { BetDoc } from '../types/game.ts';
import { convertMinor, formatMoney, normalizeCurrency } from '../lib/currency.ts';

interface CompactAllBetsPanelProps {
  currentRoundBets: BetDoc[];
  myRecentBets: BetDoc[];
  /** Pool total is shown in this currency */
  viewerCurrency?: string;
  isAuthenticated?: boolean;
  onRequireAuth?: () => void;
}

export const CompactAllBetsPanel: React.FC<CompactAllBetsPanelProps> = ({
  currentRoundBets,
  myRecentBets,
  viewerCurrency = 'USD',
  isAuthenticated = false,
  onRequireAuth,
}) => {
  const [activeTab, setActiveTab] = useState<'all' | 'my'>('all');

  const viewer = normalizeCurrency(viewerCurrency);
  const poolIsMixed = currentRoundBets.some(b => normalizeCurrency(b.currency) !== viewer);
  const totalPool = currentRoundBets.reduce(
    (acc, b) => acc + convertMinor(b.amount, normalizeCurrency(b.currency), viewer),
    0
  );

  const handleTabClick = (target: 'all' | 'my') => {
    if (target === 'my' && !isAuthenticated) {
      if (onRequireAuth) onRequireAuth();
      return;
    }
    setActiveTab(target);
  };

  return (
    <div className="w-full h-full bg-zinc-900/90 border border-zinc-800/80 rounded-xl p-2.5 flex flex-col shadow-xl backdrop-blur-md overflow-hidden min-w-0 select-none">
      {/* Header & Tabs */}
      <div className="flex items-center justify-between border-b border-zinc-800/60 pb-1.5 gap-1">
        <div className="flex items-center gap-1 bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[10px] font-bold">
          <button
            type="button"
            onClick={() => handleTabClick('all')}
            className={`px-2 py-0.5 rounded transition flex items-center gap-1 cursor-pointer ${
              activeTab === 'all'
                ? 'bg-zinc-800 text-white font-black shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Users className="w-2.5 h-2.5 text-emerald-400" />
            <span>All ({currentRoundBets.length})</span>
          </button>
          <button
            type="button"
            onClick={() => handleTabClick('my')}
            className={`px-2 py-0.5 rounded transition cursor-pointer ${
              activeTab === 'my'
                ? 'bg-zinc-800 text-white font-black shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <span>My Bets</span>
          </button>
        </div>

        {activeTab === 'all' && (
          <span className="text-[9px] font-mono text-zinc-400 font-semibold truncate">
            {poolIsMixed ? '≈ ' : ''}{formatMoney(totalPool, viewer)} pool
          </span>
        )}
      </div>

      {/* Table Column Headers */}
      <div className="grid grid-cols-12 px-1 py-1 text-[9px] uppercase font-bold text-zinc-500 border-b border-zinc-800/60 tracking-wider">
        <span className="col-span-5 truncate">User</span>
        <span className="col-span-3 text-right">Bet</span>
        <span className="col-span-4 text-right">Cash Out</span>
      </div>

      {/* Bets List Content */}
      <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 text-[10px] pr-0.5 min-h-[160px] max-h-[220px]">
        {activeTab === 'all' ? (
          currentRoundBets.length === 0 ? (
            <div className="py-8 text-center text-zinc-500 text-[11px] flex flex-col items-center justify-center gap-1">
              <span className="w-2 h-2 rounded-full bg-zinc-700 animate-pulse"></span>
              <span>Waiting for bets...</span>
            </div>
          ) : (
            currentRoundBets.map((bet) => {
              const isCashed = bet.status === 'cashed_out';
              return (
                <div
                  key={bet.betId}
                  className={`grid grid-cols-12 items-center px-1 py-1 rounded transition-colors ${
                    isCashed ? 'bg-emerald-950/30 text-emerald-300' : 'hover:bg-zinc-800/30'
                  }`}
                >
                  <div className="col-span-5 flex items-center gap-1 truncate">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isCashed ? 'bg-emerald-400' : 'bg-zinc-600'
                      }`}
                    ></span>
                    <span className="font-semibold text-zinc-200 truncate text-[10px]">
                      {bet.username}
                    </span>
                  </div>

                  <div className="col-span-3 text-right font-mono text-zinc-400 font-medium">
                    {formatMoney(bet.amount, bet.currency)}
                  </div>

                  <div className="col-span-4 text-right font-mono font-bold truncate">
                    {bet.payoutAmount ? (
                      <span className="text-emerald-400 font-black">
                        {formatMoney(bet.payoutAmount, bet.currency)}{' '}
                        <span className="text-[8px] text-emerald-500/80">
                          ({bet.cashedOutMultiplier?.toFixed(1)}x)
                        </span>
                      </span>
                    ) : (
                      <span className="text-zinc-600 text-[9px]">-</span>
                    )}
                  </div>
                </div>
              );
            })
          )
        ) : myRecentBets.length === 0 ? (
          <div className="py-8 text-center text-zinc-500 text-[11px]">
            No recent bets placed yet.
          </div>
        ) : (
          myRecentBets.slice(0, 10).map((bet) => (
            <div
              key={bet.betId}
              className="grid grid-cols-12 items-center px-1 py-1 rounded hover:bg-zinc-800/30"
            >
              <div className="col-span-5 flex items-center gap-1 truncate">
                <span
                  className={`text-[8px] px-1 py-0.2 rounded font-black uppercase ${
                    bet.status === 'cashed_out'
                      ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                      : bet.status === 'lost'
                      ? 'bg-red-950 text-red-400 border border-red-800'
                      : 'bg-amber-950 text-amber-400 border border-amber-800'
                  }`}
                >
                  {bet.status === 'cashed_out' ? 'WON' : bet.status === 'lost' ? 'LOST' : 'ACTIVE'}
                </span>
              </div>

              <div className="col-span-3 text-right font-mono text-zinc-400">
                {formatMoney(bet.amount, bet.currency)}
              </div>

              <div className="col-span-4 text-right font-mono font-bold">
                {bet.payoutAmount ? (
                  <span className="text-emerald-400">
                    {formatMoney(bet.payoutAmount, bet.currency, { signed: true })}
                  </span>
                ) : bet.status === 'lost' ? (
                  <span className="text-red-400/80 font-normal">-{formatMoney(bet.amount, bet.currency)}</span>
                ) : (
                  <span className="text-amber-400 font-normal">In flight</span>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Footer Multiplier / Activity Bar */}
      <div className="border-t border-zinc-800/60 pt-1.5 mt-auto flex items-center justify-between text-[9px] text-zinc-500">
        <span className="flex items-center gap-1">
          <TrendingUp className="w-2.5 h-2.5 text-red-500" />
          <span>Real-Time Feed</span>
        </span>
        <span className="font-mono text-zinc-400">
          {currentRoundBets.filter((b) => b.status === 'cashed_out').length} cashed out
        </span>
      </div>
    </div>
  );
};
