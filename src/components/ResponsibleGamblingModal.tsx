import React, { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { UserProfile } from '../types/game.ts';

interface ResponsibleGamblingModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserProfile;
  onUpdateSettings: (settings: {
    dailyDepositLimit?: number;
    dailyLossLimit?: number;
    selfExcludeHours?: number;
  }) => Promise<void>;
}

export const ResponsibleGamblingModal: React.FC<ResponsibleGamblingModalProps> = ({
  isOpen,
  onClose,
  user,
  onUpdateSettings,
}) => {
  const [depositLimit, setDepositLimit] = useState<string>(
    String((user.dailyDepositLimit || 100000) / 100)
  );
  const [lossLimit, setLossLimit] = useState<string>(
    String((user.dailyLossLimit || 50000) / 100)
  );
  const [excludeOption, setExcludeOption] = useState<number>(0);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSave = async () => {
    setIsSaving(true);
    setSavedMsg(null);
    try {
      await onUpdateSettings({
        dailyDepositLimit: Math.round(parseFloat(depositLimit) * 100),
        dailyLossLimit: Math.round(parseFloat(lossLimit) * 100),
        selfExcludeHours: excludeOption > 0 ? excludeOption : undefined,
      });
      setSavedMsg('Responsible gambling limits updated successfully.');
    } catch (err: unknown) {
      setSavedMsg(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl w-full max-w-lg p-6 shadow-2xl text-zinc-100 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-blue-500/10 text-blue-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-black">Responsible Gaming & Limits</h2>
              <p className="text-xs text-zinc-400">
                Safety controls, self-exclusion, and deposit safeguards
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

        <div className="mt-5 space-y-4 text-xs">
          {/* Age Compliance Banner */}
          <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-xl flex items-center justify-between">
            <div>
              <span className="font-bold text-zinc-200 block">18+ Age Verification</span>
              <span className="text-[11px] text-zinc-400">Date of Birth: {user.dateOfBirth || 'Verified'}</span>
            </div>
            <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold text-[10px] border border-emerald-800">
              VERIFIED
            </span>
          </div>

          {/* Daily Deposit Limit */}
          <div>
            <label className="block text-zinc-400 font-semibold mb-1">
              Daily Deposit Limit ($)
            </label>
            <input
              type="number"
              value={depositLimit}
              onChange={(e) => setDepositLimit(e.target.value)}
              className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl font-mono text-zinc-200 outline-none focus:border-blue-500"
            />
          </div>

          {/* Daily Loss Limit */}
          <div>
            <label className="block text-zinc-400 font-semibold mb-1">
              Daily Loss Limit ($)
            </label>
            <input
              type="number"
              value={lossLimit}
              onChange={(e) => setLossLimit(e.target.value)}
              className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl font-mono text-zinc-200 outline-none focus:border-blue-500"
            />
          </div>

          {/* Self-Exclusion Cooling Off */}
          <div>
            <label className="block text-zinc-400 font-semibold mb-1">
              Take a Break / Self-Exclusion
            </label>
            <select
              value={excludeOption}
              onChange={(e) => setExcludeOption(Number(e.target.value))}
              className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl text-zinc-200 outline-none focus:border-blue-500"
            >
              <option value={0}>No active exclusion</option>
              <option value={24}>Cooling off for 24 Hours</option>
              <option value={168}>Cooling off for 7 Days</option>
              <option value={720}>Cooling off for 30 Days</option>
            </select>
            <p className="text-[11px] text-zinc-500 mt-1">
              During a cooling-off period, you cannot place bets on any round.
            </p>
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 font-bold text-white shadow-lg shadow-blue-600/20 transition active:scale-98 text-sm"
          >
            {isSaving ? 'Saving...' : 'Save Settings'}
          </button>

          {savedMsg && (
            <div className="p-3 bg-blue-950/40 border border-blue-800 rounded-xl text-blue-300 text-center">
              {savedMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
