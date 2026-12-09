import React, { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { calculateCrashPoint } from '../lib/provably-fair.ts';
import type { RoundDoc } from '../types/game.ts';

interface ProvablyFairModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedRound?: RoundDoc | null;
}

export const ProvablyFairModal: React.FC<ProvablyFairModalProps> = ({
  isOpen,
  onClose,
  selectedRound,
}) => {
  const [serverSeed, setServerSeed] = useState<string>(
    selectedRound?.revealedSeed || ''
  );
  const [nonce, setNonce] = useState<string>(
    selectedRound ? String(selectedRound.nonce) : '1001'
  );
  const [houseEdge, setHouseEdge] = useState<string>('0.03');

  const [calcResult, setCalcResult] = useState<{
    crashPoint: number;
    hmacHash: string;
    seedHash: string;
    flightDurationSeconds: number;
  } | null>(null);

  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // The modal stays mounted, so reload inputs whenever it opens or a different round is picked
  useEffect(() => {
    if (!isOpen) return;
    setServerSeed(selectedRound?.revealedSeed || '');
    setNonce(selectedRound ? String(selectedRound.nonce) : '');
    setHouseEdge('0.03');
    setCalcResult(null);
    setError(null);
  }, [isOpen, selectedRound?.roundId]);

  if (!isOpen) return null;

  const seedHashMatches =
    calcResult && selectedRound ? calcResult.seedHash === selectedRound.seedHash : null;
  const crashPointMatches =
    calcResult && selectedRound && typeof selectedRound.crashPoint === 'number'
      ? Math.abs(calcResult.crashPoint - selectedRound.crashPoint) < 0.005
      : null;

  const handleVerify = async () => {
    if (!serverSeed.trim()) {
      setError('Please provide a server seed.');
      return;
    }
    const nonceNum = parseInt(nonce, 10);
    if (isNaN(nonceNum)) {
      setError('Please provide a valid numeric nonce.');
      return;
    }
    const edge = parseFloat(houseEdge) || 0.03;

    setIsVerifying(true);
    setError(null);
    try {
      const res = await calculateCrashPoint(serverSeed.trim(), nonceNum, edge);
      setCalcResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl w-full max-w-2xl p-6 shadow-2xl text-zinc-100 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-red-500/10 text-red-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-black">Provably Fair Verification</h2>
              <p className="text-xs text-zinc-400">
                100% cryptographic transparency. Verify any crash multiplier in-browser.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Verification Inputs */}
        <div className="mt-5 space-y-4 text-xs">
          {selectedRound && (
            <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-xl grid grid-cols-2 gap-2">
              <div>
                <span className="text-zinc-500 block">Round</span>
                <span className="font-mono text-zinc-200">#{selectedRound.nonce}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Actual crash</span>
                <span className="font-mono font-bold text-amber-400">
                  {typeof selectedRound.crashPoint === 'number'
                    ? `${selectedRound.crashPoint.toFixed(2)}x`
                    : 'Not crashed yet'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-zinc-500 block">Seed hash published before the round</span>
                <span className="font-mono text-[11px] text-zinc-300 break-all">{selectedRound.seedHash}</span>
              </div>
            </div>
          )}

          <div>
            <label className="block text-zinc-400 font-semibold mb-1">
              Revealed Server Seed (Hex 64-char string)
            </label>
            <input
              type="text"
              value={serverSeed}
              onChange={(e) => setServerSeed(e.target.value)}
              placeholder="e.g. 7f83b1657ff1fc53b92dc18148a1d65dfc2d4b1fa3d677284addd200126d9069"
              className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl font-mono text-zinc-200 outline-none focus:border-red-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-zinc-400 font-semibold mb-1">
                Round Nonce
              </label>
              <input
                type="number"
                value={nonce}
                onChange={(e) => setNonce(e.target.value)}
                placeholder="1001"
                className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl font-mono text-zinc-200 outline-none focus:border-red-500"
              />
            </div>
            <div>
              <label className="block text-zinc-400 font-semibold mb-1">
                House Edge (Default 3% = 0.03)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="0.2"
                value={houseEdge}
                onChange={(e) => setHouseEdge(e.target.value)}
                placeholder="0.03"
                className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl font-mono text-zinc-200 outline-none focus:border-red-500"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleVerify}
            disabled={isVerifying}
            className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-500 font-bold text-white text-sm shadow-lg shadow-red-600/30 transition active:scale-98"
          >
            {isVerifying ? 'Verifying with Web Crypto...' : 'Calculate Crash Point'}
          </button>

          {error && (
            <div className="p-3 bg-red-950/40 border border-red-800 rounded-xl text-red-300">
              {error}
            </div>
          )}

          {/* Mathematical Proof Output */}
          {calcResult && (
            <div className="mt-4 p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                <span className="text-zinc-400 font-bold uppercase tracking-wider">
                  Computed Crash Point:
                </span>
                <span className="text-2xl font-black text-amber-400">
                  {calcResult.crashPoint.toFixed(2)}x
                </span>
              </div>

              {(seedHashMatches !== null || crashPointMatches !== null) && (
                <div
                  className={`p-2.5 rounded-lg border font-semibold ${
                    seedHashMatches !== false && crashPointMatches !== false
                      ? 'bg-emerald-950/50 border-emerald-700 text-emerald-300'
                      : 'bg-red-950/50 border-red-700 text-red-300'
                  }`}
                >
                  {seedHashMatches === false
                    ? 'MISMATCH: this seed does not hash to the seed hash published before the round.'
                    : crashPointMatches === false
                    ? `MISMATCH: the seed derives ${calcResult.crashPoint.toFixed(2)}x but the round crashed at ${selectedRound?.crashPoint?.toFixed(2)}x.`
                    : 'VERIFIED: seed matches the published hash and the derived crash point matches the round result.'}
                </div>
              )}

              <div>
                <span className="text-zinc-400 block font-semibold">SHA-256 of entered seed:</span>
                <p className="font-mono text-[11px] text-zinc-300 break-all select-all bg-zinc-900 p-2 rounded-lg mt-0.5">
                  {calcResult.seedHash}
                </p>
              </div>

              <div>
                <span className="text-zinc-400 block font-semibold">HMAC-SHA256(ServerSeed, Nonce):</span>
                <p className="font-mono text-[11px] text-zinc-300 break-all select-all bg-zinc-900 p-2 rounded-lg mt-0.5">
                  {calcResult.hmacHash}
                </p>
              </div>

              <div className="text-[11px] text-zinc-400 bg-zinc-900/60 p-3 rounded-lg border border-zinc-800/80 leading-relaxed">
                <span className="font-bold text-zinc-200">How this works:</span>
                <br />
                1. Before round begins, the server publishes <code>SHA256(serverSeed)</code>. Because SHA-256 is a one-way cryptographic hash function, the casino cannot alter the outcome after seeing your bet.
                <br />
                2. After crash, <code>serverSeed</code> is revealed.
                <br />
                3. The 52 leading bits of <code>HMAC-SHA256(seed, nonce)</code> produce uniform <code>r in [0, 1)</code>.
                <br />
                4. Crash point is derived strictly as <code>floor(100 * (1 - 0.03) / (1 - r)) / 100</code>.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
