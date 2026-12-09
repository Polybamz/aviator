import React, { useCallback, useEffect, useState } from 'react';
import {
  Wallet,
  Smartphone,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  RotateCcw,
  CheckCircle2,
  Clock,
  Copy,
  X,
  Plus,
} from 'lucide-react';
import type {
  CollectionAccount,
  DepositRequest,
  LedgerEntryDoc,
  ManualDepositMethod,
  UserProfile,
  WithdrawalRequest,
} from '../types/game.ts';

interface WithdrawalRules {
  lastDepositAmount: number;
  minimumWithdrawal: number;
  processingTime: string;
}

const METHOD_LABEL: Record<ManualDepositMethod, string> = { momo: 'MTN MoMo', om: 'Orange Money' };
const METHOD_STYLE: Record<ManualDepositMethod, { active: string; icon: string }> = {
  momo: { active: 'border-yellow-500 bg-yellow-500/10 text-yellow-300', icon: 'text-yellow-400' },
  om: { active: 'border-orange-500 bg-orange-500/10 text-orange-300', icon: 'text-orange-400' },
};
import {
  CURRENCIES,
  SUPPORTED_CURRENCIES,
  convertMinor,
  currencyConfig,
  formatMoney,
  normalizeCurrency,
  parseAmountInput,
  toInputValue,
  type CurrencyCode,
} from '../lib/currency.ts';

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
  const [depositMethod, setDepositMethod] = useState<ManualDepositMethod>('momo');
  const [depositTxRef, setDepositTxRef] = useState('');
  const [collectionAccounts, setCollectionAccounts] = useState<CollectionAccount[] | null>(null);
  const [myDeposits, setMyDeposits] = useState<DepositRequest[]>([]);
  const [copied, setCopied] = useState(false);
  const cfg = currencyConfig(user.currency);
  const currency = cfg.code;
  const money = (minor: number, opts?: { signed?: boolean }) => formatMoney(minor, currency, opts);
  const [depositAmount, setDepositAmount] = useState(() => toInputValue(cfg.depositPresets[1], currency));
  const [depositPhone, setDepositPhone] = useState(user.phone || '');

  // Withdrawal Form State
  const [withdrawMethod, setWithdrawMethod] = useState<ManualDepositMethod>('momo');
  const [withdrawAmount, setWithdrawAmount] = useState(() => toInputValue(cfg.minWithdraw, currency));
  const [withdrawPhone, setWithdrawPhone] = useState(user.phone || '');
  const [withdrawName, setWithdrawName] = useState(user.displayName || '');
  const [myWithdrawals, setMyWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [withdrawRules, setWithdrawRules] = useState<WithdrawalRules | null>(null);

  // Reset typed amounts when the account currency changes
  const [amountsCurrency, setAmountsCurrency] = useState<CurrencyCode>(currency);
  if (amountsCurrency !== currency) {
    setAmountsCurrency(currency);
    setDepositAmount(toInputValue(cfg.depositPresets[1], currency));
    setWithdrawAmount(toInputValue(cfg.minWithdraw, currency));
  }

  const authFetchHeaders = useCallback(
    (): Record<string, string> => ({
      'X-Requested-With': 'XMLHttpRequest',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    }),
    [authToken]
  );

  // Receiving numbers + this player's deposit history (re-read when a deposit is reviewed)
  const loadDepositInfo = useCallback(async () => {
    try {
      const [accRes, depRes] = await Promise.all([
        fetch('/api/payments/collection-accounts', { credentials: 'include', headers: authFetchHeaders() }),
        fetch('/api/payments/my-deposits', { credentials: 'include', headers: authFetchHeaders() }),
      ]);
      if (accRes.ok) {
        const accounts = ((await accRes.json()).accounts || []) as CollectionAccount[];
        setCollectionAccounts(accounts);
        setDepositMethod((m) => (accounts.some((a) => a.method === m) || accounts.length === 0 ? m : accounts[0].method));
      }
      if (depRes.ok) setMyDeposits(((await depRes.json()).deposits || []) as DepositRequest[]);
      const wRes = await fetch('/api/payments/my-withdrawals', { credentials: 'include', headers: authFetchHeaders() });
      if (wRes.ok) {
        const wJson = await wRes.json();
        setMyWithdrawals((wJson.withdrawals || []) as WithdrawalRequest[]);
        setWithdrawRules(wJson.rules as WithdrawalRules);
      }
    } catch {
      // keep what we have; the form shows a retry hint when accounts never loaded
    }
  }, [authFetchHeaders]);

  useEffect(() => {
    if (isOpen) void loadDepositInfo();
  }, [isOpen, loadDepositInfo, user.pendingDepositId, user.pendingWithdrawalId]);

  if (!isOpen) return null;

  const pendingDeposit = user.pendingDepositId
    ? myDeposits.find((d) => d.id === user.pendingDepositId) ?? null
    : null;
  const hasPendingDeposit = Boolean(user.pendingDepositId);
  const hasWithdrawalInTransit = Boolean(user.pendingWithdrawalId);
  const inTransitAmount = hasWithdrawalInTransit
    ? myWithdrawals.find((w) => w.id === user.pendingWithdrawalId)?.amount ?? user.inTransitAmount ?? 0
    : 0;
  const minimumWithdrawal = withdrawRules?.minimumWithdrawal ?? cfg.minWithdraw;
  const twiceDepositRuleApplies =
    (withdrawRules?.lastDepositAmount ?? 0) > 0 && minimumWithdrawal === 2 * (withdrawRules?.lastDepositAmount ?? 0);
  const withdrawBlockedReason = hasPendingDeposit
    ? 'Locked: deposit pending approval'
    : hasWithdrawalInTransit
    ? 'A withdrawal is already in transit'
    : user.balance < minimumWithdrawal
    ? `Balance below the ${money(minimumWithdrawal)} minimum`
    : null;
  const selectedAccount = collectionAccounts?.find((a) => a.method === depositMethod) ?? null;

  const nowDate = new Date();
  const todayStartMs = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate()
  );
  const depositedTodayCents = ledger.reduce((acc, entry) => {
    if (entry.isDemo || normalizeCurrency(entry.currency) !== currency) return acc;
    if (new Date(entry.createdAt).getTime() < todayStartMs) return acc;
    if (entry.type === 'deposit') return acc + Math.abs(entry.amount);
    // Admin corrections to a claimed deposit (lowered or rejected) count against the claim
    if (entry.type === 'adjustment' && typeof entry.depositCorrection === 'number') return acc + entry.depositCorrection;
    return acc;
  }, 0);
  const withdrawnTodayCents = ledger.reduce((acc, entry) => {
    if (entry.isDemo || normalizeCurrency(entry.currency) !== currency) return acc;
    if (new Date(entry.createdAt).getTime() < todayStartMs) return acc;
    if (entry.type === 'withdrawal') return acc + Math.abs(entry.amount);
    // A rejected withdrawal returned to the wallet no longer counts toward today's total
    if (entry.type === 'adjustment' && typeof entry.withdrawalReversal === 'number') return acc - entry.withdrawalReversal;
    return acc;
  }, 0);

  const dailyDepositLimitCents = user.dailyDepositLimit ?? cfg.defaultDailyDeposit;
  const dailyWithdrawLimitCents = user.dailyWithdrawLimit ?? cfg.defaultDailyWithdraw;
  const remainingDepositCents = Math.max(0, dailyDepositLimitCents - depositedTodayCents);
  const remainingWithdrawCents = Math.max(0, dailyWithdrawLimitCents - withdrawnTodayCents);

  // Handle Demo Top-up
  const handleTopup = async () => {
    setIsProcessing(true);
    setStatusMessage(null);
    try {
      await onTopUpDemo();
      setStatusMessage({ text: `${money(cfg.topUpDemo, { signed: true })} demo credits added.`, type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Top up failed', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Switch account currency (server allows it only with a zero real balance and no bet in play)
  const handleSwitchCurrency = async (target: CurrencyCode) => {
    if (target === currency) return;
    setIsProcessing(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/user/currency', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ currency: target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not change currency');
      await onRefreshUser();
      setStatusMessage({ text: data.message || `Currency changed to ${target}.`, type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Could not change currency', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  const copyNumber = async (num: string) => {
    try {
      await navigator.clipboard.writeText(num);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable: the number is shown in full anyway
    }
  };

  // Manual deposit: player already sent the money and reports the transaction ID
  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setStatusMessage(null);

    const amountCents = parseAmountInput(depositAmount, currency);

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
          transactionRef: depositTxRef,
          senderPhone: depositPhone,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Deposit failed');
      }

      setDepositTxRef('');
      await onRefreshUser();
      await loadDepositInfo();
      setStatusMessage({ text: data.message, type: 'success' });
    } catch (err: unknown) {
      setStatusMessage({ text: err instanceof Error ? err.message : 'Deposit failed', type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  // Withdrawal request: money moves to "in transit" until an admin sends it
  const handleWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setStatusMessage(null);

    const amountCents = parseAmountInput(withdrawAmount, currency);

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
          phoneNumber: withdrawPhone,
          accountName: withdrawName,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Withdrawal failed');
      }

      await onRefreshUser();
      await loadDepositInfo();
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
                MTN MoMo • Orange Money • Deposits confirmed by our team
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
              {money(user.balance)}
            </div>
            <span className={`text-[10px] block mt-0.5 ${hasPendingDeposit ? 'text-amber-300' : 'text-zinc-400'}`}>
              {hasPendingDeposit
                ? `Includes ${pendingDeposit ? money(pendingDeposit.claimedAmount) : 'a deposit'} pending approval`
                : 'Available to play'}
            </span>
            {hasWithdrawalInTransit && (
              <span className="text-[10px] block mt-0.5 text-blue-300 font-semibold">
                + {money(inTransitAmount)} in transit (withdrawal)
              </span>
            )}
          </div>

          <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-2xl">
            <span className="text-[10px] text-zinc-400 uppercase font-extrabold tracking-wider block">
              Demo Play Credits
            </span>
            <div className="text-2xl font-black text-amber-400 mt-0.5">
              {money(user.demoBalance)}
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
            <div className="space-y-4 text-xs">
              {hasPendingDeposit ? (
                <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-amber-300">
                    <Clock className="w-4 h-4" /> Deposit awaiting approval
                  </div>
                  {pendingDeposit ? (
                    <p>
                      {money(pendingDeposit.claimedAmount)} via {METHOD_LABEL[pendingDeposit.method]} (transaction ID{' '}
                      <span className="font-mono">{pendingDeposit.transactionRef}</span>) has been added to your balance.
                    </p>
                  ) : (
                    <p>Your last deposit has been added to your balance.</p>
                  )}
                  <p className="text-amber-200/80">
                    You can play with it now. Withdrawals unlock once our team confirms the payment. If the amount we
                    receive is different, your balance is corrected by the difference.
                  </p>
                </div>
              ) : collectionAccounts === null ? (
                <div className="py-8 text-center text-zinc-500">Loading deposit options...</div>
              ) : collectionAccounts.length === 0 ? (
                <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 text-center text-zinc-400">
                  Deposits are not available right now. Please check back later.
                </div>
              ) : (
                <form onSubmit={handleDeposit} className="space-y-4">
                  <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[11px]">
                    <span className="text-zinc-400">
                      Daily Deposit Limit:{' '}
                      <strong className="text-zinc-200 font-mono">{money(dailyDepositLimitCents)}/day</strong>
                    </span>
                    <span className="text-emerald-400 font-mono font-bold">{money(remainingDepositCents)} left today</span>
                  </div>

                  {/* Step 1: provider */}
                  <div>
                    <label className="block text-zinc-400 font-semibold mb-1.5">1. Choose how you will pay</label>
                    <div className={`grid gap-2 ${collectionAccounts.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      {collectionAccounts.map((acc) => (
                        <button
                          key={acc.method}
                          type="button"
                          onClick={() => setDepositMethod(acc.method)}
                          className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                            depositMethod === acc.method
                              ? METHOD_STYLE[acc.method].active
                              : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                          }`}
                        >
                          <Smartphone className={`w-5 h-5 ${METHOD_STYLE[acc.method].icon}`} />
                          <span className="font-extrabold text-[11px]">{METHOD_LABEL[acc.method]}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Step 2: amount + where to send it */}
                  <div>
                    <label className="block text-zinc-400 font-semibold mb-1">2. Amount ({currency})</label>
                    <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-emerald-500 transition">
                      <span className="text-zinc-500 font-bold mr-2 text-sm">{cfg.symbol}</span>
                      <input
                        type="number"
                        step={cfg.decimals === 0 ? 100 : 1}
                        min={toInputValue(cfg.minDeposit, currency)}
                        max={toInputValue(cfg.maxDeposit, currency)}
                        required
                        value={depositAmount}
                        onChange={(e) => setDepositAmount(e.target.value)}
                        className="w-full py-2.5 bg-transparent font-bold text-white outline-none text-base"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2 mt-2">
                      {cfg.depositPresets.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setDepositAmount(toInputValue(amt, currency))}
                          className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-semibold text-[11px] transition"
                        >
                          {money(amt)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {selectedAccount && (
                    <div className="p-3.5 rounded-xl bg-zinc-950 border border-emerald-500/40 space-y-2">
                      <div className="text-zinc-300">
                        Send <strong className="text-white">{money(parseAmountInput(depositAmount, currency))}</strong> with{' '}
                        {METHOD_LABEL[selectedAccount.method]} to:
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-mono font-black text-lg text-white tracking-wide">{selectedAccount.number}</div>
                          <div className="text-zinc-400">Name: <strong className="text-zinc-200">{selectedAccount.accountName}</strong></div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void copyNumber(selectedAccount.number)}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold flex items-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" /> {copied ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <p className="text-[10px] text-zinc-500">
                        Check that the name shown on your phone matches before you confirm the transfer.
                      </p>
                    </div>
                  )}

                  {/* Step 3: proof */}
                  <div className="space-y-3">
                    <label className="block text-zinc-400 font-semibold">3. After sending, enter the details from your confirmation message</label>
                    <div>
                      <span className="block text-[11px] text-zinc-500 mb-1">Transaction ID</span>
                      <input
                        type="text"
                        required
                        value={depositTxRef}
                        onChange={(e) => setDepositTxRef(e.target.value)}
                        placeholder="e.g. MP240612.1530.A12345"
                        autoComplete="off"
                        className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-emerald-500 transition"
                      />
                    </div>
                    <div>
                      <span className="block text-[11px] text-zinc-500 mb-1">Phone number you sent from</span>
                      <input
                        type="tel"
                        required
                        value={depositPhone}
                        onChange={(e) => setDepositPhone(e.target.value)}
                        placeholder="+237 6XX XX XX XX"
                        className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-emerald-500 transition"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isProcessing || !selectedAccount}
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 font-black text-white shadow-lg shadow-emerald-600/30 transition active:scale-98 text-sm disabled:opacity-50"
                  >
                    {isProcessing
                      ? 'Submitting...'
                      : `I have sent ${money(parseAmountInput(depositAmount, currency))}: submit for approval`}
                  </button>
                  <p className="text-[10px] text-zinc-500 text-center">
                    The amount is added to your balance right away so you can play. Withdrawals stay locked until we
                    confirm the payment. False transaction IDs are rejected and the amount is removed.
                  </p>
                </form>
              )}

              {/* Deposit history */}
              {myDeposits.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-400">Your recent deposits</div>
                  {myDeposits.map((d) => {
                    const adjusted = d.status === 'approved' && d.approvedAmount !== d.claimedAmount;
                    const badge =
                      d.status === 'pending'
                        ? 'bg-amber-950 text-amber-300 border-amber-800'
                        : d.status === 'rejected'
                        ? 'bg-red-950 text-red-300 border-red-800'
                        : adjusted
                        ? 'bg-blue-950 text-blue-300 border-blue-800'
                        : 'bg-emerald-950 text-emerald-300 border-emerald-800';
                    return (
                      <div key={d.id} className="p-2.5 bg-zinc-950 rounded-xl border border-zinc-800/80 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className={`uppercase font-bold text-[9px] px-1.5 py-0.5 rounded border ${badge}`}>
                              {d.status === 'pending' ? 'Pending' : d.status === 'rejected' ? 'Rejected' : adjusted ? 'Adjusted' : 'Approved'}
                            </span>
                            <span className="text-zinc-300 font-semibold">{METHOD_LABEL[d.method]}</span>
                          </div>
                          <div className="text-[10px] text-zinc-500 font-mono truncate">
                            {d.transactionRef} • {new Date(d.createdAt).toLocaleString()}
                          </div>
                          {d.reviewNote && <div className="text-[10px] text-zinc-400">Note: {d.reviewNote}</div>}
                        </div>
                        <div className="text-right font-mono shrink-0">
                          <div className="font-bold text-zinc-200">{formatMoney(d.claimedAmount, d.currency)}</div>
                          {adjusted && (
                            <div className="text-[10px] text-blue-300">confirmed {formatMoney(d.approvedAmount ?? 0, d.currency)}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* WITHDRAW TAB */}
          {activeTab === 'withdraw' && (
            <div className="space-y-4 text-xs">
              {hasPendingDeposit && (
                <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 flex items-start gap-2">
                  <Clock className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                  <span>
                    Withdrawals are locked until your pending deposit is approved. You can keep playing in the
                    meantime.
                  </span>
                </div>
              )}
              {hasWithdrawalInTransit && (
                <div className="p-3.5 rounded-xl bg-blue-950/40 border border-blue-500/40 text-blue-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-blue-300">
                    <Clock className="w-4 h-4" /> {money(inTransitAmount)} in transit
                  </div>
                  <p>
                    Your withdrawal is being processed. You should receive it{' '}
                    {withdrawRules?.processingTime || 'soon'}. This money cannot be used for betting. If it cannot be
                    sent, it returns to your wallet.
                  </p>
                </div>
              )}

              <form onSubmit={handleWithdrawal} className="space-y-4">
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[11px]">
                  <span className="text-zinc-400">
                    Daily Withdraw Limit:{' '}
                    <strong className="text-zinc-200 font-mono">{money(dailyWithdrawLimitCents)}/day</strong>
                  </span>
                  <span className="text-blue-400 font-mono font-bold">{money(remainingWithdrawCents)} left today</span>
                </div>

                <div>
                  <label className="block text-zinc-400 font-semibold mb-1.5">1. Where should we send it?</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(['momo', 'om'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setWithdrawMethod(m)}
                        className={`p-3 rounded-xl border flex flex-col items-center gap-1.5 transition ${
                          withdrawMethod === m ? METHOD_STYLE[m].active : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                        }`}
                      >
                        <Smartphone className={`w-5 h-5 ${METHOD_STYLE[m].icon}`} />
                        <span className="font-extrabold text-[11px]">{METHOD_LABEL[m]}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-zinc-400 font-semibold">2. Amount ({currency})</label>
                    <button
                      type="button"
                      onClick={() => setWithdrawAmount(toInputValue(user.balance, currency))}
                      className="text-blue-400 hover:underline font-bold text-[10px]"
                    >
                      Max ({money(user.balance)})
                    </button>
                  </div>
                  <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-blue-500 transition">
                    <span className="text-zinc-500 font-bold mr-2 text-sm">{cfg.symbol}</span>
                    <input
                      type="number"
                      step={cfg.decimals === 0 ? 100 : 0.5}
                      min={toInputValue(minimumWithdrawal, currency)}
                      required
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      className="w-full py-2.5 bg-transparent font-bold text-white outline-none text-base"
                    />
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-1">
                    Minimum {money(minimumWithdrawal)}
                    {twiceDepositRuleApplies && (
                      <> : twice your last deposit of {money(withdrawRules?.lastDepositAmount ?? 0)}</>
                    )}
                    .
                  </p>
                </div>

                <div className="space-y-3">
                  <label className="block text-zinc-400 font-semibold">3. Your {METHOD_LABEL[withdrawMethod]} account</label>
                  <div>
                    <span className="block text-[11px] text-zinc-500 mb-1">{METHOD_LABEL[withdrawMethod]} number</span>
                    <input
                      type="tel"
                      required
                      value={withdrawPhone}
                      onChange={(e) => setWithdrawPhone(e.target.value)}
                      placeholder="+237 6XX XX XX XX"
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl font-mono text-zinc-100 outline-none focus:border-blue-500 transition"
                    />
                  </div>
                  <div>
                    <span className="block text-[11px] text-zinc-500 mb-1">Name registered on that account</span>
                    <input
                      type="text"
                      required
                      value={withdrawName}
                      onChange={(e) => setWithdrawName(e.target.value)}
                      placeholder="Account holder name"
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700/80 rounded-xl text-zinc-100 outline-none focus:border-blue-500 transition"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isProcessing || withdrawBlockedReason !== null}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 font-black text-white shadow-lg shadow-blue-600/30 transition active:scale-98 text-sm disabled:opacity-50"
                >
                  {isProcessing
                    ? 'Submitting...'
                    : withdrawBlockedReason ??
                      `Withdraw ${money(parseAmountInput(withdrawAmount, currency))} to ${METHOD_LABEL[withdrawMethod]}`}
                </button>
                <p className="text-[10px] text-zinc-500 text-center">
                  The amount leaves your wallet now and is sent by our team
                  {withdrawRules?.processingTime ? ` ${withdrawRules.processingTime}` : ''}. Check the number and name
                  carefully.
                </p>
              </form>

              {myWithdrawals.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-zinc-400">Your recent withdrawals</div>
                  {myWithdrawals.map((w) => {
                    const badge =
                      w.status === 'pending'
                        ? 'bg-blue-950 text-blue-300 border-blue-800'
                        : w.status === 'rejected'
                        ? 'bg-red-950 text-red-300 border-red-800'
                        : 'bg-emerald-950 text-emerald-300 border-emerald-800';
                    return (
                      <div key={w.id} className="p-2.5 bg-zinc-950 rounded-xl border border-zinc-800/80 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className={`uppercase font-bold text-[9px] px-1.5 py-0.5 rounded border ${badge}`}>
                              {w.status === 'pending' ? 'In transit' : w.status === 'rejected' ? 'Returned' : 'Paid'}
                            </span>
                            <span className="text-zinc-300 font-semibold">{METHOD_LABEL[w.method]}</span>
                          </div>
                          <div className="text-[10px] text-zinc-500 font-mono truncate">
                            {w.phone} • {new Date(w.createdAt).toLocaleString()}
                          </div>
                          {w.payoutRef && <div className="text-[10px] text-zinc-400 font-mono">Ref: {w.payoutRef}</div>}
                          {w.reviewNote && <div className="text-[10px] text-zinc-400">Note: {w.reviewNote}</div>}
                        </div>
                        <div className="text-right font-mono font-bold text-zinc-200 shrink-0">
                          {formatMoney(w.amount, w.currency)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* AUDIT LEDGER TAB */}
          {activeTab === 'ledger' && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-400 mb-2">
                Append-only server ledger audit trail ({ledger.length} entries)
              </div>
              <div className="max-h-[340px] overflow-y-auto space-y-1.5 pr-1">
                {ledger.length === 0 && (
                  <div className="py-8 text-center text-zinc-500">No ledger entries yet.</div>
                )}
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
                        {new Date(entry.createdAt).toLocaleString()} • {entry.isDemo ? 'Demo' : 'Real Cash'}
                      </span>
                    </div>

                    <div className="text-right">
                      <span
                        className={`font-mono font-bold ${
                          entry.amount >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatMoney(entry.amount, entry.currency, { signed: true })}
                      </span>
                      <div className="text-[10px] text-zinc-500 font-mono">
                        bal: {formatMoney(entry.balanceAfter, entry.currency)}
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
                  {money(user.demoBalance)}
                </div>
                <p className="text-[11px] text-zinc-500 mt-1">
                  Play money in {currency} • Practice without risk
                </p>
              </div>

              <button
                type="button"
                onClick={handleTopup}
                disabled={isProcessing}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 font-bold text-zinc-950 shadow-lg shadow-amber-500/20 transition active:scale-98 text-sm flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>{isProcessing ? 'Processing Ledger Credit...' : `Top Up Demo Credits (${money(cfg.topUpDemo, { signed: true })})`}</span>
              </button>

              {/* Account currency */}
              <div className="p-4 bg-zinc-950 rounded-2xl border border-zinc-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-zinc-300 font-bold">Account Currency</span>
                  <span className="text-[10px] text-zinc-500">Bets, balances and limits use this currency</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {SUPPORTED_CURRENCIES.map((code) => (
                    <button
                      key={code}
                      type="button"
                      disabled={isProcessing}
                      onClick={() => handleSwitchCurrency(code)}
                      className={`py-2.5 rounded-xl border text-xs font-bold transition disabled:opacity-50 ${
                        code === currency
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-300'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-600'
                      }`}
                    >
                      {code} • {CURRENCIES[code].label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-zinc-500 leading-relaxed">
                  To switch, your real cash balance must be zero (withdraw it first) and no bet can be in play.
                  Demo credits are converted at {formatMoney(100, 'USD')} = {formatMoney(convertMinor(100, 'USD', 'XAF'), 'XAF')}.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
