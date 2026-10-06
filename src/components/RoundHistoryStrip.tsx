import React from 'react';
import type { RoundDoc } from '../types/game.ts';

interface RoundHistoryStripProps {
  history: RoundDoc[];
  onSelectRound: (round: RoundDoc) => void;
}

export const RoundHistoryStrip: React.FC<RoundHistoryStripProps> = ({
  history,
  onSelectRound,
}) => {
  return (
    <div className="w-full flex items-center gap-1.5 overflow-x-auto py-1 px-1 scrollbar-none select-none touch-pan-x">
      <span className="text-[10px] font-black uppercase tracking-wider text-zinc-500 whitespace-nowrap mr-1 flex items-center gap-1">
        <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
        HISTORY
      </span>
      {history.slice(0, 24).map((round) => {
        const mult = round.crashPoint ?? 1.0;
        let colorClasses = 'bg-blue-950/60 text-blue-400 border-blue-800/60 hover:border-blue-500';
        if (mult >= 10.0) {
          colorClasses = 'bg-amber-950/70 text-amber-400 border-amber-600/70 hover:border-amber-400 font-black shadow-sm shadow-amber-500/20';
        } else if (mult >= 2.0) {
          colorClasses = 'bg-purple-950/60 text-purple-400 border-purple-800/60 hover:border-purple-500';
        }

        return (
          <button
            key={round.roundId}
            type="button"
            onClick={() => onSelectRound(round)}
            title={`Round #${round.nonce} - Click to verify Provably Fair`}
            className={`px-2.5 py-1 rounded-full text-xs font-mono font-bold border transition transform active:scale-95 whitespace-nowrap cursor-pointer ${colorClasses}`}
          >
            {mult.toFixed(2)}x
          </button>
        );
      })}
    </div>
  );
};
