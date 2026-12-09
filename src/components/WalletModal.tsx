import React, { useState } from 'react';
import {
  Wallet,
  Smartphone,
  Coins,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  RotateCcw,
  CheckCircle2,
  X,
  Plus,
} from 'lucide-react';
import type { LedgerEntryDoc, PaymentMethod, UserProfile } from '../types/game.ts';

interface WalletModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserProfile;
  authToken?: string | null;
  ledger: LedgerEntryDoc[];
  onTopUpDemo: () => Promise<void>;
  onRefreshUser: () => Promise<void>;
  realMoneyEnabled: boolean;
}

export const WalletModal: React.FC<WalletModalProps> = ({
  isOpen,
  onClose,
  user,
  authToken,
  ledger,
  onTopUpDemo,
  onRefreshUser,
}) => {
  const [activeTab, setActiveTab] = useState<'balance' | 'deposit' | 'withdraw' | 'ledger'>('deposit');
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // Deposit Form State
  const [depositMethod, setDepositMethod] = useState<PaymentMethod>('momo');
  const [depositAmount, setDepositAmount] = useState('10.00');
  const [depositPhone, setDepositPhone] = useState(user.phone || '');
  const [depositCoin, setDepositCoin] = useState('USDT (TRC-20)');

  // Withdrawal Form State
  const [withdrawMethod, setWithdrawMethod] = useState<PaymentMethod>('momo');
  const [withdrawAmount, setWithdrawAmount] = useState('10.00');
  const [withdrawPhone, setWithdrawPhone] = useState(user.phone || '');
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [withdrawName, setWithdrawName] = useState(user.displayName || '');

  if (!isOpen) return null;

  const nowDate = new Date();
  const todayStartMs = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate()
  );
  const depositedTodayCents = ledger.reduce((acc, entry) => {
    if (entry.isDemo || entry.type !== 'deposit') return acc;
    return new Date(entry.createdAt).getTime() >= todayStartMs ? acc + Math.abs(entry.amount) : acc;
  }, 0);
  const withdrawnTodayCents = ledger.reduce((acc, entry) => {
    if (entry.isDemo || entry.type !== 'withdrawal') return acc;
    return new Date(entry.createdAt).getTime() >= todayStartMs ? acc + Math.abs(entry.amount) : acc;
  }, 0);

  const dailyDepositLimitCents = user.dailyDepositLimit ?? 100000;
  const dailyWithdrawLimitCents = user.dailyWithdrawLimit ?? 50000;
  const remainingDepositCents = Math.max(0, dailyDepositLimitCents - depositedTodayCents);
  const remainingWithdrawCents = Math.max(0, dailyWithdrawLimitCents - withdrawnTodayCents);

  // Handle Demo Top-up
  const handleTopup = async () => {
    setIsProcessing(true);
    setStatusMessage(null);
    try {
      await onTopUpDemo();
      setStatusMessage({ text: '+$1,000.00 Demo Credits added successfully!', type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Top up failed', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Handle Real Deposit (MoMo, OM, Crypto)
  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setStatusMessage(null);

    const amountCents = Math.round((parseFloat(depositAmount) || 0) * 100);

    try {
      const res = await fetch('/api/payments/deposit', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          method: depositMethod,
          amountCents,
          currency: 'USD',
          phoneNumber: depositPhone,
          cryptoCoin: depositCoin,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Deposit failed');
      }

      await onRefreshUser();
      setStatusMessage({ text: data.message, type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Deposit failed', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Handle Real Withdrawal (MoMo, OM, Crypto)
  const handleWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setStatusMessage(null);

    const amountCents = Math.round((parseFloat(withdrawAmount) || 0) * 100);

    try {
      const res = await fetch('/api/payments/withdraw', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          method: withdrawMethod,
          amountCents,
          currency: 'USD',
          phoneNumber: withdrawPhone,
          cryptoAddress: withdrawAddress,
          accountName: withdrawName,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Withdrawal failed');
      }

      await onRefreshUser();
      setStatusMessage({ text: data.message, type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Withdrawal failed', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl sm:rounded-3xl w-full max-w-xl p-4 sm:p-7 shadow-2xl text-zinc-100 max-h-[94vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-emerald-500/10 text-emerald-400 font-bold">
              <Wallet className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-black">Cashier & Financial Wallet</h2>
              <p className="text-xs text-zinc-400">
                MTN MoMo • Orange Money (OM) • Crypto • Instant Payouts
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

        {/* Real & Demo Balance Cards */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          <div className="p-3.5 bg-gradient-to-br from-emerald-950/60 to-zinc-950 border border-emerald-500/40 rounded-2xl">
            <span className="text-[10px] text-emerald-400 uppercase font-extrabold tracking-wider block">
              Real Cash Balance
            </span>
            <div className="text-2xl font-black text-white mt-0.5">
              ${(user.balance / 100).toFixed(2)}
            </div>
            <span className="text-[10px] text-zinc-400 block mt-0.5">
              Available for withdrawal
            </span>
          </div>

          <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-2xl">
            <span className="text-[10px] text-zinc-400 uppercase font-extrabold tracking-wider block">
              Demo Play Credits
            </span>
            <div className="text-2xl font-black text-amber-400 mt-0.5">
              ${(user.demoBalance / 100).toFixed(2)}
            </div>
            <span className="text-[10px] text-zinc-500 block mt-0.5">
              Practice simulation
            </span>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center gap-1.5 mt-5 bg-zinc-950 p-1 rounded-xl border border-zinc-800 text-xs font-bold">
          <button
            type="button"
            onClick={() => {
              setActiveTab('deposit');
              setStatusMessage(null);
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 ${
              activeTab === 'deposit'
                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/30'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ArrowDownLeft className="w-3.5 h-3.5" />
            Deposit
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('withdraw');
              setStatusMessage(null);
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 ${
              activeTab === 'withdraw'
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ArrowUpRight className="w-3.5 h-3.5" />
            Withdraw
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('ledger');
              setStatusMessage(null);
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 ${
              activeTab === 'ledger'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Audit Ledger
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('balance');
              setStatusMessage(null);
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 ${
              activeTab === 'balance'
                ? 'bg-zinc-800 text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Demo Top Up
          </button>
        </div>

        {/* Status Message */}
        {statusMessage && (
          <div
            className={`mt-4 p-3 rounded-xl border text-xs text-center font-medium flex items-center justify-center gap-2 ${
              statusMessage.type === 'success'
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                : 'bg-red-950/60 border-red-500/50 text-red-300'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}

        {/* Tab Content */}
        <div className="mt-4">
          {/* DEPOSIT TAB */}
          {activeTab === 'deposit' && (
            <form onSubmit={handleDeposit} className="space-y-4 text-xs">
              <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[11px]">
                <span className="text-zinc-400">
                  Admin Daily Deposit Limit:{' '}
                  <strong className="text-zinc-200 font-mono">
                    ${(dailyDepositLimitCents / 100).toFixed(2)}/day
                  </strong>
                </span>
                <span className="text-emerald-400 font-mono font-bold">
                  ${(remainingDepositCents / 100).toFixed(2)} left today
                </span>
              </div>
              <div>
                <label className="block text-zinc-400 font-semibold mb-1.5">
                  Select Deposit Method
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setDepositMethod('momo')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      depositMethod === 'momo'
                        ? 'border-yellow-500 bg-yellow-500/10 text-yellow-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Smartphone className="w-5 h-5 text-yellow-400" />
                    <span className="font-extrabold text-[11px]">MTN MoMo</span>
                    <span className="text-[9px] opacity-75">Mobile Money</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDepositMethod('om')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      depositMethod === 'om'
                        ? 'border-orange-500 bg-orange-500/10 text-orange-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Smartphone className="w-5 h-5 text-orange-400" />
                    <span className="font-extrabold text-[11px]">Orange Money</span>
                    <span className="text-[9px] opacity-75">OM Instant</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDepositMethod('crypto')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      depositMethod === 'crypto'
                        ? 'border-teal-500 bg-teal-500/10 text-teal-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Coins className="w-5 h-5 text-teal-400" />
                    <span className="font-extrabold text-[11px]">Crypto Wallet</span>
                    <span className="text-[9px] opacity-75">USDT, BTC, ETH</span>
                  </button>
                </div>
              </div>

              {/* Amount Input */}
              <div>
                <label className="block text-zinc-400 font-semibold mb-1">
                  Amount to Deposit ($ USD)
                </label>
                <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-emerald-500 transition">
                  <span className="text-zinc-500 font-bold mr-2 text-sm">$</span>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    max="10000"
                    required
                    value={depositAmount}
                    onChange={(e) => setDepositAmount(e.target.value)}
                    className="w-full py-2.5 bg-transparent font-bold text-white outline-none text-base"
                  />
                </div>
                <div className="flex gap-2 mt-2">
                  {['5.00', '10.00', '25.00', '50.00', '100.00'].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setDepositAmount(amt)}
                      className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-semibold text-[11px] transition"
                    >
                      ${parseInt(amt, 10)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Method-specific inputs */}
              {(depositMethod === 'momo' || depositMethod === 'om') && (
                <div>
                  <label className="block text-zinc-400 font-semibold mb-1">
                    {depositMethod === 'momo' ? 'MTN MoMo' : 'Orange Money'} Mobile Number
                  </label>
                  <input
                    type="tel"
                    required
                    value={depositPhone}
                    onChange={(e) => setDepositPhone(e.target.value)}
                    placeholder="+233 24 123 4567 or +237 69 123 4567"
                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-emerald-500 transition"
                  />
                  <p className="text-[10px] text-zinc-500 mt-1">
                    A USSD prompt will be sent to your phone. Approve the request to fund your account instantly.
                  </p>
                </div>
              )}

              {depositMethod === 'crypto' && (
                <div>
                  <label className="block text-zinc-400 font-semibold mb-1">
                    Select Coin & Network
                  </label>
                  <select
                    value={depositCoin}
                    onChange={(e) => setDepositCoin(e.target.value)}
                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl text-zinc-200 outline-none"
                  >
                    <option>USDT (TRC-20)</option>
                    <option>USDT (BEP-20)</option>
                    <option>Bitcoin (BTC)</option>
                    <option>Ethereum (ETH)</option>
                  </select>
                </div>
              )}

              <button
                type="submit"
                disabled={isProcessing}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 font-black text-white shadow-lg shadow-emerald-600/30 transition active:scale-98 text-sm"
              >
                {isProcessing
                  ? 'Confirming Payment with Gateway...'
                  : `Deposit $${(parseFloat(depositAmount) || 0).toFixed(2)} via ${depositMethod.toUpperCase()}`}
              </button>
            </form>
          )}

          {/* WITHDRAW TAB */}
          {activeTab === 'withdraw' && (
            <form onSubmit={handleWithdrawal} className="space-y-4 text-xs">
              <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[11px]">
                <span className="text-zinc-400">
                  Admin Daily Withdraw Limit:{' '}
                  <strong className="text-zinc-200 font-mono">
                    ${(dailyWithdrawLimitCents / 100).toFixed(2)}/day
                  </strong>
                </span>
                <span className="text-blue-400 font-mono font-bold">
                  ${(remainingWithdrawCents / 100).toFixed(2)} left today
                </span>
              </div>
              <div>
                <label className="block text-zinc-400 font-semibold mb-1.5">
                  Select Payout Destination
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setWithdrawMethod('momo')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      withdrawMethod === 'momo'
                        ? 'border-yellow-500 bg-yellow-500/10 text-yellow-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Smartphone className="w-5 h-5 text-yellow-400" />
                    <span className="font-extrabold text-[11px]">MTN MoMo</span>
                    <span className="text-[9px] opacity-75">Instant Payout</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setWithdrawMethod('om')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      withdrawMethod === 'om'
                        ? 'border-orange-500 bg-orange-500/10 text-orange-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Smartphone className="w-5 h-5 text-orange-400" />
                    <span className="font-extrabold text-[11px]">Orange Money</span>
                    <span className="text-[9px] opacity-75">Instant Payout</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setWithdrawMethod('crypto')}
                    className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                      withdrawMethod === 'crypto'
                        ? 'border-teal-500 bg-teal-500/10 text-teal-300'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <Coins className="w-5 h-5 text-teal-400" />
                    <span className="font-extrabold text-[11px]">Crypto Wallet</span>
                    <span className="text-[9px] opacity-75">Direct On-Chain</span>
                  </button>
                </div>
              </div>

              {/* Amount to Withdraw */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-zinc-400 font-semibold">
                    Amount to Withdraw ($ USD)
                  </label>
                  <button
                    type="button"
                    onClick={() => setWithdrawAmount((user.balance / 100).toFixed(2))}
                    className="text-blue-400 hover:underline font-bold text-[10px]"
                  >
                    Max (${(user.balance / 100).toFixed(2)})
                  </button>
                </div>
                <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-blue-500 transition">
                  <span className="text-zinc-500 font-bold mr-2 text-sm">$</span>
                  <input
                    type="number"
                    step="0.50"
                    min="2"
                    required
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    className="w-full py-2.5 bg-transparent font-bold text-white outline-none text-base"
                  />
                </div>
              </div>

              {/* Method-specific inputs */}
              {(withdrawMethod === 'momo' || withdrawMethod === 'om') && (
                <>
                  <div>
                    <label className="block text-zinc-400 font-semibold mb-1">
                      Recipient Registered Name
                    </label>
                    <input
                      type="text"
                      required
                      value={withdrawName}
                      onChange={(e) => setWithdrawName(e.target.value)}
                      placeholder="Account holder name"
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl text-zinc-100 outline-none focus:border-blue-500 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-zinc-400 font-semibold mb-1">
                      {withdrawMethod === 'momo' ? 'MTN MoMo' : 'Orange Money'} Mobile Number
                    </label>
                    <input
                      type="tel"
                      required
                      value={withdrawPhone}
                      onChange={(e) => setWithdrawPhone(e.target.value)}
                      placeholder="+233 24 123 4567 or +237 69 123 4567"
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-blue-500 transition"
                    />
                  </div>
                </>
              )}

              {withdrawMethod === 'crypto' && (
                <div>
                  <label className="block text-zinc-400 font-semibold mb-1">
                    Destination USDT (TRC-20) Wallet Address
                  </label>
                  <input
                    type="text"
                    required
                    value={withdrawAddress}
                    onChange={(e) => setWithdrawAddress(e.target.value)}
                    placeholder="e.g. TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE"
                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-blue-500 transition"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={isProcessing || user.balance < 200}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 font-black text-white shadow-lg shadow-blue-600/30 transition active:scale-98 text-sm disabled:opacity-50"
              >
                {isProcessing
                  ? 'Transacting Payout...'
                  : user.balance < 200
                  ? 'Insufficient Real Balance (Min $2.00)'
                  : `Withdraw $${(parseFloat(withdrawAmount) || 0).toFixed(2)} to ${withdrawMethod.toUpperCase()}`}
              </button>
            </form>
          )}

          {/* AUDIT LEDGER TAB */}
          {activeTab === 'ledger' && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-400 mb-2">
                Append-only server ledger audit trail ({ledger.length} entries)
              </div>
              <div className="max-h-[340px] overflow-y-auto space-y-1.5 pr-1">
                {ledger.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2.5 bg-zinc-950 rounded-xl border border-zinc-800/80 flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`uppercase font-bold text-[10px] px-1.5 py-0.5 rounded ${
                            entry.type === 'payout' || entry.type === 'topup' || entry.type === 'deposit'
                              ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                              : 'bg-red-950 text-red-400 border border-red-800'
                          }`}
                        >
                          {entry.type}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400 truncate max-w-[150px]">
                          {entry.refId}
                        </span>
                      </div>
                      <span className="text-[10px] text-zinc-500">
                        {new Date(entry.createdAt).toLocaleTimeString()} • {entry.isDemo ? 'Demo' : 'Real Cash'}
                      </span>
                    </div>

                    <div className="text-right">
                      <span
                        className={`font-mono font-bold ${
                          entry.amount >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {entry.amount >= 0 ? '+' : ''}${(entry.amount / 100).toFixed(2)}
                      </span>
                      <div className="text-[10px] text-zinc-500 font-mono">
                        bal: ${(entry.balanceAfter / 100).toFixed(2)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* DEMO TOP UP TAB */}
          {activeTab === 'balance' && (
            <div className="space-y-4">
              <div className="p-5 bg-zinc-950 rounded-2xl border border-zinc-800 text-center">
                <span className="text-xs text-zinc-400 uppercase font-semibold">
                  Demo Play-Money Balance
                </span>
                <div className="text-3xl font-black text-amber-400 mt-1">
                  ${(user.demoBalance / 100).toFixed(2)}
                </div>
                <p className="text-[11px] text-zinc-500 mt-1">
                  100,000 integer cents • Practice without risk
                </p>
              </div>

              <button
                type="button"
                onClick={handleTopup}
                disabled={isProcessing}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 font-bold text-zinc-950 shadow-lg shadow-amber-500/20 transition active:scale-98 text-sm flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>{isProcessing ? 'Processing Ledger Credit...' : 'Top Up Demo Credits (+$1,000.00)'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
