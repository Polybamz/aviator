export type RoundStatus = 'scheduled' | 'betting' | 'flying' | 'crashed';

export interface RoundDoc {
  roundId: string;
  status: RoundStatus;
  bettingOpensAt: number; // Epoch ms
  bettingClosesAt: number; // Epoch ms
  startTime: number; // Epoch ms
  crashTime: number; // Epoch ms
  crashPoint?: number; // Only present when status === 'crashed'
  seedHash: string; // Public SHA-256 of serverSeed
  revealedSeed?: string; // Only present after crash
  nonce: number;
  totalBets: number;
  totalWagered: number;
  totalPayout: number;
  createdAt: string;
}

export interface RoundSecretDoc {
  roundId: string;
  serverSeed: string;
  crashPoint: number;
  nonce: number;
  isManualOverride?: boolean;
}

export interface AdminCrashControl {
  mode: 'auto' | 'manual';
  pinnedCrashPoint: number | null;
  queuedCrashPoints: number[];
  updatedBy?: string;
  updatedAt: string;
}

export type BetStatus = 'placed' | 'cashed_out' | 'lost' | 'refunded';

export interface BetDoc {
  betId: string;
  roundId: string;
  userId: string;
  username: string;
  panelIndex: 1 | 2;
  amount: number; // integer cents
  autoCashout?: number; // e.g. 2.50
  status: BetStatus;
  cashedOutMultiplier?: number;
  payoutAmount?: number; // integer cents
  cashedOutAt?: number;
  isDemo: boolean;
  idempotencyKey?: string;
  createdAt: string;
}

export type LedgerEntryType =
  | 'deposit'
  | 'withdrawal'
  | 'bet'
  | 'payout'
  | 'refund'
  | 'adjustment'
  | 'topup';

export interface LedgerEntryDoc {
  id: string;
  userId: string;
  type: LedgerEntryType;
  amount: number; // cents (negative for bet/withdrawal, positive for payout/deposit)
  balanceAfter: number; // cents
  refId: string;
  idempotencyKey?: string;
  isDemo: boolean;
  createdAt: string;
}

export type PaymentMethod = 'momo' | 'om' | 'airtel' | 'crypto' | 'bank';

export interface PaymentTransaction {
  id: string;
  userId: string;
  type: 'deposit' | 'withdrawal';
  method: PaymentMethod;
  amountCents: number;
  currency: string;
  status: 'pending' | 'completed' | 'failed';
  accountDetails: {
    phoneNumber?: string;
    cryptoAddress?: string;
    cryptoCoin?: string;
    accountName?: string;
    bankName?: string;
  };
  reference: string;
  createdAt: string;
}

export interface AdminPaymentLimits {
  dailyDepositLimitCents: number;
  dailyWithdrawLimitCents: number;
  updatedBy?: string;
  updatedAt: string;
}

export interface UserProfile {
  uid: string;
  email: string;
  phone?: string;
  displayName: string;
  country?: string;
  currency: string;
  balance: number; // cents (real money)
  demoBalance: number; // cents (demo credits)
  isRealMoney: boolean;
  isVerified: boolean;
  ageVerified: boolean;
  dateOfBirth?: string;
  kycStatus: 'none' | 'pending' | 'verified' | 'rejected';
  role: 'user' | 'admin';
  selfExcludedUntil?: string | null;
  dailyDepositLimit?: number;
  dailyWithdrawLimit?: number;
  hasCustomPaymentLimits?: boolean;
  dailyLossLimit?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClientRoundState {
  currentRound: RoundDoc | null;
  nextRounds: RoundDoc[];
  history: RoundDoc[];
  serverTime: number;
  timeOffset: number; // serverTime - clientLocalTime
}

export interface CashoutResult {
  success: boolean;
  betId: string;
  payoutAmount: number;
  multiplier: number;
  newBalance: number;
  error?: string;
}

export interface PlaceBetResult {
  success: boolean;
  bet: BetDoc;
  newBalance: number;
  error?: string;
}
