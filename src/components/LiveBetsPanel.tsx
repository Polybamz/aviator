import React, { useState } from 'react';
import type { BetDoc } from '../types/game.ts';
import { convertMinor, formatMoney, normalizeCurrency } from '../lib/currency.ts';

interface LiveBetsPanelProps {
  currentRoundBets: BetDoc[];
  myRecentBets: BetDoc[];
  /** Pool total is shown in this currency */
  viewerCurrency?: string;
  currentMultiplier: number;
  isAuthenticated?: boolean;
  onRequireAuth?: () => void;
}

export const LiveBetsPanel: React.FC<LiveBetsPanelProps> = ({
  currentRoundBets,
  myRecentBets,
  viewerCurrency = 'USD',
  currentMultiplier: _currentMultiplier,
  isAuthenticated = false,
  onRequireAuth,
}) => {
  const [tab, setTab] = useState<'all' | 'my'>('all');

  // Bets come in USD and XAF: convert each to the viewer's currency at the indicative rate
  const viewer = normalizeCurrency(viewerCurrency);
  const poolIsMixed = currentRoundBets.some(b => normalizeCurrency(b.currency) !== viewer);
  const totalWagered = currentRoundBets.reduce(
    (acc, b) => acc + convertMinor(b.amount, normalizeCurrency(b.currency), viewer),
    0
  );

  const handleTabChange = (nextTab: 'all' | 'my') => {
    if (nextTab === 'my' && !isAuthenticated) {
      if (onRequireAuth) onRequireAuth();
      return;
    }
    setTab(nextTab);
  };

  return (
    <div className="w-full lg:w-80 bg-zinc-900/90 border border-zinc-800/80 rounded-2xl flex flex-col h-[520px] lg:h-auto shadow-xl backdrop-blur-md overflow-hidden">
      {/* Tab Header */}
      <div className="flex items-center justify-between p-3 border-b border-zinc-800 bg-zinc-950/60">
        <div className="flex items-center gap-1.5 bg-zinc-900 p-1 rounded-xl border border-zinc-800">
          <button
            type="button"
            onClick={() => handleTabChange('all')}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition ${
              tab === 'all'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            All Bets ({currentRoundBets.length})
          </button>
          <button
            type="button"
            onClick={() => handleTabChange('my')}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition ${
              tab === 'my'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            My Bets
          </button>
        </div>

        {tab === 'all' && (
          <div className="text-[11px] font-mono text-zinc-400 font-semibold">
            {poolIsMixed ? '≈ ' : ''}{formatMoney(totalWagered, viewer)} pool
          </div>
        )}
      </div>

      {/* Bets Table Header */}
      <div className="grid grid-cols-12 px-3 py-2 text-[10px] uppercase font-bold text-zinc-500 border-b border-zinc-800/60 tracking-wider">
        <span className="col-span-4">User</span>
        <span className="col-span-3 text-right">Bet</span>
        <span className="col-span-2 text-right">Mult</span>
        <span className="col-span-3 text-right">Cash Out</span>
      </div>

      {/* Bets List Content */}
      <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-1 text-xs">
        {tab === 'all' ? (
          currentRoundBets.length === 0 ? (
            <div className="py-12 text-center text-zinc-500 text-xs">
              Waiting for bets to be placed...
            </div>
          ) : (
            currentRoundBets.map((bet) => {
              const isCashed = bet.status === 'cashed_out';
              return (
                <div
                  key={bet.betId}
                  className={`grid grid-cols-12 items-center px-2 py-2 rounded-lg transition-colors ${
                    isCashed ? 'bg-emerald-950/20 text-emerald-300' : 'hover:bg-zinc-800/40'
                  }`}
                >
                  <div className="col-span-4 flex items-center gap-1.5 truncate">
                    <span className="w-1.5 h-1.5 rounded-full bg-zinc-600"></span>
                    <span className="font-semibold text-zinc-300 truncate">
                      {bet.username}
                    </span>
                  </div>

                  <div className="col-span-3 text-right font-mono text-zinc-400 font-medium">
                    {formatMoney(bet.amount, bet.currency)}
                  </div>

                  <div className="col-span-2 text-right font-mono font-bold">
                    {bet.cashedOutMultiplier ? (
                      <span className="text-amber-400">
                        {bet.cashedOutMultiplier.toFixed(2)}x
                      </span>
                    ) : (
                      <span className="text-zinc-600">-</span>
                    )}
                  </div>

                  <div className="col-span-3 text-right font-mono font-bold">
                    {bet.payoutAmount ? (
                      <span className="text-emerald-400">
                        {formatMoney(bet.payoutAmount, bet.currency, { signed: true })}
                      </span>
                    ) : (
                      <span className="text-zinc-600">-</span>
                    )}
                  </div>
                </div>
              );
            })
          )
        ) : myRecentBets.length === 0 ? (
          <div className="py-12 text-center text-zinc-500 text-xs">
            No bets placed yet.
          </div>
        ) : (
          myRecentBets.map((bet) => (
            <div
              key={bet.betId}
              className="grid grid-cols-12 items-center px-2 py-2 rounded-lg hover:bg-zinc-800/40"
            >
              <div className="col-span-4 flex items-center gap-1">
                <span className="text-[10px] px-1 py-0.5 rounded bg-zinc-800 text-zinc-400 font-bold">
                  P{bet.panelIndex}
                </span>
                <span
                  className={`text-[10px] font-bold uppercase ${
                    bet.status === 'cashed_out'
                      ? 'text-emerald-400'
                      : bet.status === 'lost'
                      ? 'text-red-400'
                      : 'text-amber-400'
                  }`}
                >
                  {bet.status === 'cashed_out'
                    ? 'Won'
                    : bet.status === 'lost'
                    ? 'Lost'
                    : bet.status === 'refunded'
                    ? 'Refund'
                    : 'Active'}
                </span>
                {bet.isDemo && (
                  <span className="text-[9px] text-zinc-500 font-semibold">demo</span>
                )}
              </div>

              <div className="col-span-3 text-right font-mono text-zinc-300">
                {formatMoney(bet.amount, bet.currency)}
              </div>

              <div className="col-span-2 text-right font-mono font-bold text-amber-400">
                {bet.cashedOutMultiplier ? `${bet.cashedOutMultiplier.toFixed(2)}x` : '-'}
              </div>

              <div className="col-span-3 text-right font-mono font-bold">
                {bet.payoutAmount ? (
                  <span className="text-emerald-400">
                    {formatMoney(bet.payoutAmount, bet.currency, { signed: true })}
                  </span>
                ) : bet.status === 'lost' ? (
                  <span className="text-red-500">-{formatMoney(bet.amount, bet.currency)}</span>
                ) : (
                  <span className="text-zinc-500">active</span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
