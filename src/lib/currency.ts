/**
 * Account currencies. Every amount in the app (balances, bets, ledger, limits) is an integer
 * in the MINOR unit of the account's currency:
 *   USD -> cents (100 per dollar)
 *   XAF -> whole francs (the CFA franc has no minor unit)
 * Shared by server and client so limits and formatting always agree.
 */
export type CurrencyCode = 'USD' | 'XAF';

export interface CurrencyConfig {
  code: CurrencyCode;
  label: string;
  symbol: string;
  decimals: 0 | 2;
  minBet: number;
  maxBet: number;
  maxPayout: number;
  initialDemo: number;
  topUpDemo: number;
  minDeposit: number;
  maxDeposit: number;
  minWithdraw: number;
  defaultDailyDeposit: number;
  defaultDailyWithdraw: number;
  defaultDailyLoss: number;
  /** +/- step on the bet input, in minor units */
  betStep: number;
  /** quick bet buttons, in minor units */
  quickBets: number[];
  /** deposit preset buttons, in minor units */
  depositPresets: number[];
}

export const CURRENCIES: Record<CurrencyCode, CurrencyConfig> = {
  USD: {
    code: 'USD',
    label: 'US Dollar',
    symbol: '$',
    decimals: 2,
    minBet: 10, // $0.10
    maxBet: 50000, // $500
    maxPayout: 1000000, // $10,000
    initialDemo: 100000, // $1,000
    topUpDemo: 100000,
    minDeposit: 100, // $1
    maxDeposit: 10000000, // $100,000
    minWithdraw: 200, // $2
    defaultDailyDeposit: 100000, // $1,000
    defaultDailyWithdraw: 50000, // $500
    defaultDailyLoss: 50000, // $500
    betStep: 100,
    quickBets: [100, 200, 500, 1000],
    depositPresets: [500, 1000, 2500, 5000, 10000],
  },
  XAF: {
    code: 'XAF',
    label: 'CFA Franc (BEAC)',
    symbol: 'FCFA',
    decimals: 0,
    minBet: 100,
    maxBet: 300000,
    maxPayout: 6000000,
    initialDemo: 600000,
    topUpDemo: 600000,
    minDeposit: 600,
    maxDeposit: 60000000,
    minWithdraw: 1200,
    defaultDailyDeposit: 600000,
    defaultDailyWithdraw: 300000,
    defaultDailyLoss: 300000,
    betStep: 500,
    quickBets: [500, 1000, 2500, 5000],
    depositPresets: [2500, 5000, 10000, 25000, 50000],
  },
};

export const SUPPORTED_CURRENCIES: CurrencyCode[] = ['USD', 'XAF'];

/** Indicative rate, used only to convert play-money credits and to show a combined pool. */
export const XAF_PER_USD = 600;

/** Countries whose players default to XAF at sign-up (CEMAC zone). */
export const XAF_COUNTRIES = ['CM', 'GA', 'CG', 'TD', 'CF', 'GQ'];

/** Unknown or legacy values (e.g. 'GHS' stored by older sign-ups) are treated as USD. */
export function normalizeCurrency(code?: string | null): CurrencyCode {
  return code === 'XAF' ? 'XAF' : 'USD';
}

export function currencyConfig(code?: string | null): CurrencyConfig {
  return CURRENCIES[normalizeCurrency(code)];
}

function groupDigits(intPart: string, sep: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/** "$1,234.56" or "12 500 FCFA". Pass signed=true to prefix "+" on positive amounts. */
export function formatMoney(minor: number, code?: string | null, opts: { signed?: boolean } = {}): string {
  const cfg = currencyConfig(code);
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const sign = negative ? '-' : opts.signed && abs > 0 ? '+' : '';
  if (cfg.decimals === 0) {
    return `${sign}${groupDigits(String(abs), ' ')} ${cfg.symbol}`;
  }
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${cfg.symbol}${groupDigits(String(whole), ',')}.${cents}`;
}

/** Minor units -> the string shown in an amount input ("12.50" or "12500"). */
export function toInputValue(minor: number, code?: string | null): string {
  const cfg = currencyConfig(code);
  return cfg.decimals === 0 ? String(Math.round(minor)) : (minor / 100).toFixed(2);
}

/** Amount input string -> minor units (NaN-safe: returns 0). */
export function parseAmountInput(value: string, code?: string | null): number {
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  const cfg = currencyConfig(code);
  return cfg.decimals === 0 ? Math.round(n) : Math.round(n * 100);
}

/** Converts between account currencies at the indicative rate (demo credits / display only). */
export function convertMinor(minor: number, from: CurrencyCode, to: CurrencyCode): number {
  if (from === to) return minor;
  if (from === 'USD' && to === 'XAF') return Math.round((minor / 100) * XAF_PER_USD);
  return Math.round((minor / XAF_PER_USD) * 100); // XAF -> USD cents
}
