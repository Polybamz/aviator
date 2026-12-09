import React, { useEffect, useState } from 'react';
import { Zap, X } from 'lucide-react';
import type { RoundDoc } from '../types/game.ts';

interface AdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  authToken?: string | null;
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
  recentRoundsWithSecrets: (RoundDoc & {
    secret?: {
      roundId: string;
      serverSeed: string;
      crashPoint: number;
      nonce: number;
    };
  })[];
}

export const AdminModal: React.FC<AdminModalProps> = ({ isOpen, onClose, authToken }) => {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen) return;
    const fetchAdminData = async () => {
      setIsLoading(true);
      try {
        const res = await fetch('/api/admin/overview', {
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
        });
        if (res.ok) {
          const json = await res.json();
          setData(json);
        }
      } catch {
        // Silently handle network interruptions
      } finally {
        setIsLoading(false);
      }
    };
    fetchAdminData();
  }, [isOpen, authToken]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md overflow-y-auto">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl w-full max-w-4xl p-6 shadow-2xl text-zinc-100 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-black">Operator & Risk Dashboard</h2>
              <p className="text-xs text-zinc-400">
                Server-Authoritative Metrics • GGR Analytics • Round Secrets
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

        {isLoading ? (
          <div className="py-12 text-center text-zinc-400">Loading operator telemetry...</div>
        ) : data ? (
          <div className="mt-5 space-y-6">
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
                  Recent Rounds & Unhashed Server Secrets (Audit Log)
                </h3>
                <span className="text-[10px] text-zinc-500">Live Server Store</span>
              </div>
              <div className="max-h-72 overflow-y-auto border border-zinc-800 rounded-xl bg-zinc-950">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-900/90 text-zinc-400 border-b border-zinc-800 sticky top-0">
                    <tr>
                      <th className="p-2.5 font-semibold">Round ID</th>
                      <th className="p-2.5 font-semibold">Status</th>
                      <th className="p-2.5 font-semibold">Nonce</th>
                      <th className="p-2.5 font-semibold">Crash Point</th>
                      <th className="p-2.5 font-semibold">Server Seed (Truncated)</th>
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
                        <td className="p-2.5 text-zinc-400">{r.nonce}</td>
                        <td className="p-2.5 font-bold text-amber-400">
                          {r.secret?.crashPoint.toFixed(2)}x
                        </td>
                        <td className="p-2.5 text-zinc-500 truncate max-w-[140px]">
                          {r.secret?.serverSeed ? `${r.secret.serverSeed.slice(0, 16)}...` : 'Hidden'}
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
