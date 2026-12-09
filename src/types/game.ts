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
  /** Currency of `amount` / `payoutAmount`. Missing on legacy records = USD. */
  currency?: 'USD' | 'XAF';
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
  /** Currency of `amount` / `balanceAfter`. Missing on legacy records = USD. */
  currency?: 'USD' | 'XAF';
  /**
   * Set on the adjustment written when an admin reviews a manual deposit: approved minus claimed
   * (0 - claimed on rejection). `amount` is the balance change actually applied, which can be
   * smaller when the player had already spent the money (balance never goes below zero).
   */
  depositCorrection?: number;
  /** Set on the adjustment that returns a rejected withdrawal to the wallet (positive amount) */
  withdrawalReversal?: number;
  createdAt: string;
}

/* ---------- Manual mobile-money withdrawals (money in transit until an admin pays it) ---------- */

export type WithdrawalRequestStatus = 'pending' | 'paid' | 'rejected';

export interface WithdrawalRequest {
  id: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  method: ManualDepositMethod;
  currency: 'USD' | 'XAF';
  /** Taken out of the wallet at request time (minor units); held in transit */
  amount: number;
  /** Where the admin must send the money */
  phone: string;
  accountName: string;
  /** Last deposit used for the 2× rule, for the audit trail */
  lastDepositAmount: number;
  status: WithdrawalRequestStatus;
  /** Provider transaction ID of the admin's transfer (when paid) */
  payoutRef?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  createdAt: string;
}

export interface WithdrawalSettings {
  /** Shown to the player after requesting, e.g. "within 24 hours" */
  processingTime: string;
}

/* ---------- Manual mobile-money deposits (player sends money, admin confirms) ---------- */

export type ManualDepositMethod = 'momo' | 'om';

/** A number the operator receives deposits on, set by the admin. */
export interface CollectionAccount {
  method: ManualDepositMethod;
  number: string;
  accountName: string;
  enabled: boolean;
}

export type DepositRequestStatus = 'pending' | 'approved' | 'rejected';

export interface DepositRequest {
  id: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  method: ManualDepositMethod;
  currency: 'USD' | 'XAF';
  /** What the player says they sent (credited immediately, minor units) */
  claimedAmount: number;
  /** What the admin confirmed (0 when rejected) */
  approvedAmount?: number;
  /** Transaction ID from the provider's confirmation SMS (normalized, unique) */
  transactionRef: string;
  /** The number the player sent from */
  senderPhone: string;
  /** Where the player was told to send it */
  collectionNumber: string;
  collectionName: string;
  status: DepositRequestStatus;
  /** Balance change applied at review (≤ 0 unless the admin approved more than claimed) */
  balanceAdjustment?: number;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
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
  /** Global defaults for USD accounts (cents) */
  dailyDepositLimitCents: number;
  dailyWithdrawLimitCents: number;
  /** Global defaults for XAF accounts (whole francs) */
  xafDailyDepositLimit?: number;
  xafDailyWithdrawLimit?: number;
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
  /** Set while a manual deposit awaits admin approval: withdrawals are locked until then */
  pendingDepositId?: string | null;
  /** Set while a withdrawal is in transit (amount already taken from `balance`) */
  pendingWithdrawalId?: string | null;
  /** Amount of that withdrawal, so the wallet can show it without another request */
  inTransitAmount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClientRoundState {
  currentRound: RoundDoc | null;
  nextRounds: Array<Pick<RoundDoc, 'roundId' | 'nonce' | 'seedHash' | 'status'>>;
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
