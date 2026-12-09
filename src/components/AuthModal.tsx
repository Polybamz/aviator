import React, { useState, useEffect } from 'react';
import {
  X,
  Zap,
  Mail,
  Lock,
  User as UserIcon,
  Phone,
  ShieldCheck,
  Globe,
  LogIn,
  UserPlus,
} from 'lucide-react';
import type { UserProfile } from '../types/game.ts';
import {
  SUPPORTED_CURRENCIES,
  XAF_COUNTRIES,
  currencyConfig,
  formatMoney,
  type CurrencyCode,
} from '../lib/currency.ts';

interface AuthModalProps {
  isOpen: boolean;
  onClose?: () => void;
  onAuthSuccess: (user: UserProfile, token: string) => void;
  canDismiss?: boolean;
  notice?: string | null;
  /** 'page' renders the card on its own full page (the /login route) instead of an overlay. */
  variant?: 'modal' | 'page';
}

const COUNTRIES = [
  { code: 'GH', name: 'Ghana', dial: '+233', currency: 'GHS' },
  { code: 'CM', name: 'Cameroon', dial: '+237', currency: 'XAF' },
  { code: 'CI', name: 'Ivory Coast', dial: '+225', currency: 'XOF' },
  { code: 'SN', name: 'Senegal', dial: '+221', currency: 'XOF' },
  { code: 'KE', name: 'Kenya', dial: '+254', currency: 'KES' },
  { code: 'UG', name: 'Uganda', dial: '+256', currency: 'UGX' },
  { code: 'NG', name: 'Nigeria', dial: '+234', currency: 'NGN' },
  { code: 'ZA', name: 'South Africa', dial: '+27', currency: 'ZAR' },
  { code: 'US', name: 'United States', dial: '+1', currency: 'USD' },
  { code: 'GB', name: 'United Kingdom', dial: '+44', currency: 'GBP' },
  { code: 'FR', name: 'France / EU', dial: '+33', currency: 'EUR' },
];

const defaultCurrencyFor = (countryCode: string): CurrencyCode =>
  XAF_COUNTRIES.includes(countryCode) ? 'XAF' : 'USD';

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  onAuthSuccess,
  canDismiss = false,
  notice = null,
  variant = 'modal',
}) => {
  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [selectedCountry, setSelectedCountry] = useState(COUNTRIES[0]);
  const [accountCurrency, setAccountCurrency] = useState<CurrencyCode>(() => defaultCurrencyFor(COUNTRIES[0].code));
  const [ageChecked, setAgeChecked] = useState(true);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [persistenceConfigured, setPersistenceConfigured] = useState<boolean>(true);
  const [persistenceIssue, setPersistenceIssue] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/api/auth/status', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.persistenceConfigured === 'boolean') {
          setPersistenceConfigured(data.persistenceConfigured);
          setPersistenceIssue(typeof data.issue === 'string' ? data.issue : null);
        }
      })
      .catch(() => {
        // Ignore transient check errors
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      if (mode === 'register') {
        if (!ageChecked) {
          throw new Error('You must verify you are 18 years of age or older.');
        }

        // Accept a local number (leading 0 dropped) or a full international number starting with '+'
        const cleanedPhone = phone.trim().replace(/[\s()-]/g, '');
        const fullPhone = cleanedPhone
          ? cleanedPhone.startsWith('+')
            ? cleanedPhone
            : `${selectedCountry.dial}${cleanedPhone.replace(/^0+/, '')}`
          : undefined;

        const res = await fetch('/api/auth/register', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            displayName,
            email,
            phone: fullPhone,
            password,
            country: selectedCountry.code,
            currency: accountCurrency,
            ageVerified: ageChecked,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to create account');
        }

        setPassword('');
        onAuthSuccess(data.user, data.token);
        if (onClose) onClose();
      } else {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            identifier: email,
            password,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Invalid credentials');
        }

        setPassword('');
        onAuthSuccess(data.user, data.token);
        if (onClose) onClose();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setIsLoading(false);
    }
  };

  const handleQuickDemo = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          identifier: 'pilot@aviator.casino',
          password: 'pilot123',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setPassword('');
        onAuthSuccess(data.user, data.token);
        if (onClose) onClose();
      } else {
        throw new Error(data.error);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      className={
        variant === 'page'
          ? 'min-h-screen flex items-center justify-center p-4 bg-[#05070a]'
          : 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md overflow-y-auto'
      }
    >
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-3xl w-full max-w-md p-6 sm:p-7 shadow-2xl text-zinc-100 relative">
        {canDismiss && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-5 right-5 text-zinc-400 hover:text-white p-1.5 rounded-lg hover:bg-zinc-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        {/* Aviator Badge */}
        <div className="flex items-center gap-3 mb-5">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-red-500 to-rose-700 flex items-center justify-center text-white shadow-lg shadow-red-500/30 transform -rotate-6">
            <svg className="w-7 h-7 fill-current" viewBox="0 0 24 24">
              <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
            </svg>
          </div>
          <div>
            <h2 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
              AVIATOR <span className="text-red-500 text-lg font-bold">CRASH</span>
            </h2>
            <p className="text-xs text-zinc-400">
              {mode === 'register' ? 'Create player account for MoMo & Crypto payouts' : 'Welcome back, Pilot'}
            </p>
          </div>
        </div>

        {/* Mode Selector Tabs */}
        <div className="flex bg-zinc-950 p-1 rounded-xl border border-zinc-800 mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition flex items-center justify-center gap-1.5 ${
              mode === 'register'
                ? 'bg-red-600 text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Create Account</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition flex items-center justify-center gap-1.5 ${
              mode === 'login'
                ? 'bg-zinc-800 text-white shadow-md'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In</span>
          </button>
        </div>

        {/* Cloud Persistence Warning (Vercel without KV) */}
        {!persistenceConfigured && !notice && !error && (
          <div className="mb-4 p-3 bg-amber-950/50 border border-amber-600/40 rounded-xl text-amber-200 text-xs">
            {persistenceIssue ||
              'Cloud storage (Upstash Redis / Vercel KV) is not connected on this deployment yet, so newly created accounts cannot be saved across servers.'}
          </div>
        )}

        {/* Session / Notice Alert */}
        {notice && !error && (
          <div className="mb-4 p-3 bg-amber-950/50 border border-amber-600/40 rounded-xl text-amber-200 text-xs">
            {notice}
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          {mode === 'register' && (
            <div>
              <label className="block text-zinc-400 font-semibold mb-1">
                Player Display Name
              </label>
              <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-red-500 transition">
                <UserIcon className="w-4 h-4 text-zinc-500 mr-2" />
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. SkyPilot99"
                  className="w-full py-2.5 bg-transparent text-zinc-100 outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-zinc-400 font-semibold mb-1">
              Email Address {mode === 'login' && 'or Phone'}
            </label>
            <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-red-500 transition">
              <Mail className="w-4 h-4 text-zinc-500 mr-2" />
              <input
                type="text"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="pilot@example.com"
                className="w-full py-2.5 bg-transparent text-zinc-100 outline-none"
              />
            </div>
          </div>

          {mode === 'register' && (
            <div>
              <label className="block text-zinc-400 font-semibold mb-1">
                Country & Mobile Money (MoMo / OM)
              </label>
              <div className="grid grid-cols-12 gap-2">
                <div className="col-span-5 flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-2">
                  <Globe className="w-3.5 h-3.5 text-zinc-500 mr-1 shrink-0" />
                  <select
                    value={selectedCountry.code}
                    onChange={(e) => {
                      const found = COUNTRIES.find((c) => c.code === e.target.value);
                      if (found) {
                        setSelectedCountry(found);
                        setAccountCurrency(defaultCurrencyFor(found.code));
                      }
                    }}
                    className="w-full py-2.5 bg-transparent text-zinc-200 outline-none text-xs"
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} ({c.dial})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="col-span-7 flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-2.5 focus-within:border-red-500 transition">
                  <Phone className="w-3.5 h-3.5 text-zinc-500 mr-1.5 shrink-0" />
                  <span className="text-zinc-500 font-mono text-xs mr-1 select-none">
                    {selectedCountry.dial}
                  </span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="241234567"
                    className="w-full py-2.5 bg-transparent text-zinc-100 outline-none font-mono"
                  />
                </div>
              </div>
              <p className="text-[10px] text-zinc-500 mt-1">
                Used for instant MTN MoMo & Orange Money (OM) deposits and payouts.
              </p>
            </div>
          )}

          {mode === 'register' && (
            <div>
              <label className="block text-zinc-400 font-semibold mb-1">Account Currency</label>
              <div className="grid grid-cols-2 gap-2">
                {SUPPORTED_CURRENCIES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setAccountCurrency(code)}
                    className={`py-2.5 rounded-xl border text-xs font-bold transition ${
                      accountCurrency === code
                        ? 'border-red-500 bg-red-500/10 text-red-300'
                        : 'border-zinc-700/80 bg-zinc-950 text-zinc-400 hover:border-zinc-600'
                    }`}
                  >
                    {code === 'XAF' ? 'XAF (FCFA)' : 'USD ($)'}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-zinc-500 mt-1">
                You bet, deposit and withdraw in this currency. You can change it later from the Cashier.
              </p>
            </div>
          )}

          <div>
            <label className="block text-zinc-400 font-semibold mb-1">Password</label>
            <div className="flex items-center bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 focus-within:border-red-500 transition">
              <Lock className="w-4 h-4 text-zinc-500 mr-2" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full py-2.5 bg-transparent text-zinc-100 outline-none"
              />
            </div>
          </div>

          {mode === 'register' && (
            <label className="flex items-start gap-2.5 text-[11px] text-zinc-400 cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                required
                checked={ageChecked}
                onChange={(e) => setAgeChecked(e.target.checked)}
                className="accent-red-500 w-4 h-4 rounded mt-0.5"
              />
              <span>
                I certify I am <strong className="text-white">18 years of age or older</strong> and agree to Responsible Gaming rules and Terms of Service.
              </span>
            </label>
          )}

          {error && (
            <div className="p-3 bg-red-950/60 border border-red-800 rounded-xl text-red-300 text-xs">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 font-bold text-white shadow-lg shadow-red-600/30 transition active:scale-98 text-sm disabled:opacity-50 mt-2 flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <span>Securing Pilot Credentials...</span>
            ) : mode === 'register' ? (
              <>
                <ShieldCheck className="w-4 h-4" />
                <span>Create Account & Claim {formatMoney(currencyConfig(accountCurrency).initialDemo, accountCurrency)} Demo</span>
              </>
            ) : (
              <>
                <LogIn className="w-4 h-4" />
                <span>Sign In & Play</span>
              </>
            )}
          </button>
        </form>

        {/* Quick Demo Test Option */}
        <div className="mt-5 pt-4 border-t border-zinc-800 text-center">
          <p className="text-[11px] text-zinc-400 mb-2">Want to test with a pre-configured account?</p>
          <button
            type="button"
            onClick={handleQuickDemo}
            disabled={isLoading}
            className="w-full py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-xl text-xs font-semibold transition flex items-center justify-center gap-1.5"
          >
            <Zap className="w-4 h-4 text-amber-400" />
            <span>One-Click Demo Pilot (Captain Ace)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
