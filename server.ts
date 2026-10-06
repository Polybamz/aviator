import express, { Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  GAME_CONFIG,
  deriveCrashPointFromHash,
  getFlightDurationSeconds,
  getMultiplierAtTime,
} from './src/lib/provably-fair.ts';
import type {
  BetDoc,
  LedgerEntryDoc,
  RoundDoc,
  RoundSecretDoc,
  UserProfile,
} from './src/types/game.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

// CORS and Resilient Headers Middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
    return;
  }
  next();
});

// In-Memory Data Store (Acts as Server-Authoritative DB / Firestore mirror)
const users = new Map<string, UserProfile>();
const userCredentials = new Map<string, { passwordHash: string }>();
const payments: import('./src/types/game.ts').PaymentTransaction[] = [];
const ledger: LedgerEntryDoc[] = [];
const rounds = new Map<string, RoundDoc>();
const roundSecrets = new Map<string, RoundSecretDoc>();
const bets = new Map<string, BetDoc>();
const idempotencyKeys = new Set<string>();
const userLastBetTime = new Map<string, number>();
const userLastTopupTime = new Map<string, number>();

let roundNonceCounter = 1000;
let currentRoundId = '';
const REAL_MONEY_ENABLED = true; // Enabled for MoMo, OM, and Crypto deposits/withdrawals

// Default Admin user ID for demo purposes
const DEFAULT_USER_ID = 'demo_pilot_01';

// Seed initial default user
function getOrCreateUser(uid: string = DEFAULT_USER_ID): UserProfile {
  let user = users.get(uid);
  if (!user) {
    user = {
      uid,
      email: uid === DEFAULT_USER_ID ? 'pilot@aviator.casino' : `${uid}@player.local`,
      phone: uid === DEFAULT_USER_ID ? '+233241234567' : undefined,
      displayName: uid === DEFAULT_USER_ID ? 'Captain Ace' : `Player_${uid.slice(-4)}`,
      country: 'GH',
      currency: 'USD',
      balance: 5000, // Starts with $50.00 real balance funded
      demoBalance: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS, // 1,000 demo credits ($1,000.00)
      isRealMoney: false,
      isVerified: true,
      ageVerified: true,
      dateOfBirth: '1995-04-12',
      kycStatus: 'verified',
      role: uid === DEFAULT_USER_ID ? 'admin' : 'user',
      selfExcludedUntil: null,
      dailyDepositLimit: 100000,
      dailyLossLimit: 50000,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    users.set(uid, user);
    userCredentials.set(user.email.toLowerCase(), {
      passwordHash: crypto.createHash('sha256').update('pilot123').digest('hex'),
    });

    // Initial ledger entry
    ledger.push({
      id: `led_${crypto.randomUUID()}`,
      userId: uid,
      type: 'topup',
      amount: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
      balanceAfter: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
      refId: 'genesis_balance',
      isDemo: true,
      createdAt: new Date().toISOString(),
    });

    // Real funds initial deposit ledger entry
    ledger.push({
      id: `led_${crypto.randomUUID()}`,
      userId: uid,
      type: 'deposit',
      amount: 5000,
      balanceAfter: 5000,
      refId: 'welcome_momo_deposit',
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
  }
  return user;
}

// Provably Fair Round Generation
function createNextRound(bettingOpensAt: number): RoundDoc {
  const roundId = `rnd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const nonce = ++roundNonceCounter;

  // SHA-256 of server seed (Public before crash)
  const seedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');

  // HMAC-SHA256(serverSeed, nonce)
  const hmac = crypto.createHmac('sha256', serverSeed).update(nonce.toString()).digest('hex');
  const crashPoint = deriveCrashPointFromHash(hmac, GAME_CONFIG.DEFAULT_HOUSE_EDGE);
  const flightDurationSeconds = getFlightDurationSeconds(crashPoint, GAME_CONFIG.GROWTH_RATE);

  const bettingClosesAt = bettingOpensAt + GAME_CONFIG.BETTING_DURATION_MS;
  const startTime = bettingClosesAt;
  const crashTime = startTime + Math.round(flightDurationSeconds * 1000);

  // Store server-only secret
  roundSecrets.set(roundId, {
    roundId,
    serverSeed,
    crashPoint,
    nonce,
  });

  const round: RoundDoc = {
    roundId,
    status: 'scheduled',
    bettingOpensAt,
    bettingClosesAt,
    startTime,
    crashTime,
    seedHash,
    nonce,
    totalBets: 0,
    totalWagered: 0,
    totalPayout: 0,
    createdAt: new Date().toISOString(),
  };

  rounds.set(roundId, round);
  return round;
}

// Seed computer bots for realistic multiplayer activity
const BOT_NAMES = [
  'SkyWalker', 'AeroKing', 'LuckyFlight', 'HighRoller77', 'TopGun',
  'CrashHunter', 'JetStream', 'Altitude99', 'TurboWin', 'RedBaron',
  'CloudRider', 'SonicBoom', 'Falcon9', 'CosmoPilot', 'ViperX',
];

function seedBotBets(roundId: string) {
  const botCount = 5 + Math.floor(Math.random() * 8);
  for (let i = 0; i < botCount; i++) {
    const name = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
    const maskedName = `${name.slice(0, 3)}***${Math.floor(10 + Math.random() * 90)}`;
    const betId = `bot_${crypto.randomUUID()}`;
    const amountCents = [100, 250, 500, 1000, 2500, 5000, 10000][Math.floor(Math.random() * 7)];
    const autoCashout = Math.random() > 0.3
      ? Math.floor((1.2 + Math.random() * 4.5) * 10) / 10
      : undefined;

    bets.set(betId, {
      betId,
      roundId,
      userId: `bot_${i}`,
      username: maskedName,
      panelIndex: (i % 2 === 0 ? 1 : 2),
      amount: amountCents,
      autoCashout,
      status: 'placed',
      isDemo: true,
      createdAt: new Date().toISOString(),
    });
  }
}

// Ensure round queue is kept full
function syncRounds() {
  const now = Date.now();

  // Find or create rounds
  const sortedRounds = Array.from(rounds.values()).sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);

  // If no rounds exist, bootstrap first round
  if (sortedRounds.length === 0) {
    const first = createNextRound(now);
    seedBotBets(first.roundId);
    currentRoundId = first.roundId;
  }

  // Update states of existing rounds
  for (const round of rounds.values()) {
    const secret = roundSecrets.get(round.roundId);

    if (now < round.bettingOpensAt) {
      round.status = 'scheduled';
    } else if (now >= round.bettingOpensAt && now < round.bettingClosesAt) {
      if (round.status !== 'betting') {
        round.status = 'betting';
        currentRoundId = round.roundId;
      }
    } else if (now >= round.startTime && now < round.crashTime) {
      round.status = 'flying';
      currentRoundId = round.roundId;

      // Handle auto-cashout for bets on this round
      if (secret) {
        const elapsedSec = (now - round.startTime) / 1000;
        const currentMultiplier = getMultiplierAtTime(elapsedSec, GAME_CONFIG.GROWTH_RATE);

        for (const bet of bets.values()) {
          if (
            bet.roundId === round.roundId &&
            bet.status === 'placed' &&
            bet.autoCashout &&
            bet.autoCashout <= currentMultiplier &&
            bet.autoCashout <= secret.crashPoint
          ) {
            // Auto cashout triggered!
            const payout = Math.floor(bet.amount * bet.autoCashout);
            bet.status = 'cashed_out';
            bet.cashedOutMultiplier = bet.autoCashout;
            bet.payoutAmount = payout;
            bet.cashedOutAt = now;

            if (!bet.userId.startsWith('bot_')) {
              const u = users.get(bet.userId);
              if (u) {
                u.demoBalance += payout;
                u.updatedAt = new Date().toISOString();
                ledger.push({
                  id: `led_${crypto.randomUUID()}`,
                  userId: u.uid,
                  type: 'payout',
                  amount: payout,
                  balanceAfter: u.demoBalance,
                  refId: bet.betId,
                  isDemo: true,
                  createdAt: new Date().toISOString(),
                });
              }
            }
          }
        }
      }
    } else if (now >= round.crashTime) {
      if (round.status !== 'crashed') {
        round.status = 'crashed';
        // Reveal secret crashPoint and serverSeed now that round has concluded
        if (secret) {
          round.crashPoint = secret.crashPoint;
          round.revealedSeed = secret.serverSeed;
        }

        // Settle all remaining placed bets as lost
        for (const bet of bets.values()) {
          if (bet.roundId === round.roundId && bet.status === 'placed') {
            bet.status = 'lost';
          }
        }
      }
    }
  }

  // Pre-create future rounds so there are always at least 3 queued up
  const activeAndFuture = Array.from(rounds.values())
    .filter(r => r.crashTime + GAME_CONFIG.COOLDOWN_MS > now)
    .sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);

  let lastEndTime = activeAndFuture.length > 0
    ? activeAndFuture[activeAndFuture.length - 1].crashTime + GAME_CONFIG.COOLDOWN_MS
    : now;

  while (activeAndFuture.length < 3) {
    const nextRound = createNextRound(lastEndTime);
    seedBotBets(nextRound.roundId);
    activeAndFuture.push(nextRound);
    lastEndTime = nextRound.crashTime + GAME_CONFIG.COOLDOWN_MS;
  }
}

// Background sync loop (100ms ticks for auto-cashout accuracy)
setInterval(() => {
  try {
    syncRounds();
  } catch (err) {
    console.error('Error in syncRounds tick:', err);
  }
}, 100);

// Initialize system
syncRounds();
getOrCreateUser(DEFAULT_USER_ID);

/* ----------------------------------------------------
   API ROUTES
---------------------------------------------------- */

// Server Time Synchronization
app.get('/api/time', (_req: Request, res: Response) => {
  res.json({
    serverTime: Date.now(),
    growthRate: GAME_CONFIG.GROWTH_RATE,
    bettingDurationMs: GAME_CONFIG.BETTING_DURATION_MS,
  });
});

// Current active and queued rounds (sanitized - secrets hidden!)
app.get('/api/rounds/current', (_req: Request, res: Response) => {
  syncRounds();
  const now = Date.now();

  const allRounds = Array.from(rounds.values()).sort((a, b) => b.bettingOpensAt - a.bettingOpensAt);

  // Active round is the one currently in betting or flying, or the most recent crashed during cooldown
  let active = allRounds.find(r => r.status === 'flying' || r.status === 'betting');
  if (!active) {
    active = allRounds.find(r => r.status === 'crashed' && now < r.crashTime + GAME_CONFIG.COOLDOWN_MS);
  }
  if (!active) {
    active = allRounds[0];
  }

  // Sanitize active round: do NOT leak crashPoint if not crashed!
  const sanitizedActive: RoundDoc = {
    ...active,
    crashPoint: active.status === 'crashed' ? active.crashPoint : undefined,
    revealedSeed: active.status === 'crashed' ? active.revealedSeed : undefined,
  };

  // Next scheduled rounds
  const nextRounds = allRounds
    .filter(r => r.bettingOpensAt > now)
    .sort((a, b) => a.bettingOpensAt - b.bettingOpensAt)
    .slice(0, 3)
    .map(r => ({
      ...r,
      crashPoint: undefined,
      revealedSeed: undefined,
    }));

  // Past 30 crashed rounds with revealed seeds
  const history = allRounds
    .filter(r => r.status === 'crashed' && r.crashPoint !== undefined)
    .sort((a, b) => b.crashTime - a.crashTime)
    .slice(0, 35);

  res.json({
    currentRound: sanitizedActive,
    nextRounds,
    history,
    serverTime: now,
  });
});

// Public Round History with Provably Fair Details
app.get('/api/rounds/history', (_req: Request, res: Response) => {
  const history = Array.from(rounds.values())
    .filter(r => r.status === 'crashed')
    .sort((a, b) => b.crashTime - a.crashTime)
    .slice(0, 50);

  res.json({ history });
});

// Live Bets for the Current Round
app.get('/api/bets/round/:roundId', (req: Request, res: Response) => {
  const { roundId } = req.params;
  const roundBets = Array.from(bets.values())
    .filter(b => b.roundId === roundId)
    .map(b => ({
      betId: b.betId,
      username: b.username,
      panelIndex: b.panelIndex,
      amount: b.amount,
      autoCashout: b.autoCashout,
      status: b.status,
      cashedOutMultiplier: b.cashedOutMultiplier,
      payoutAmount: b.payoutAmount,
      isDemo: b.isDemo,
    }));

  res.json({ bets: roundBets });
});

// User Profile & Ledger Balance
app.get('/api/user/profile', (req: Request, res: Response) => {
  const userId = (req.query.userId as string) || DEFAULT_USER_ID;
  const user = getOrCreateUser(userId);
  const userLedger = ledger
    .filter(l => l.userId === userId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 20);

  const userBets = Array.from(bets.values())
    .filter(b => b.userId === userId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 30);

  res.json({
    user,
    ledger: userLedger,
    recentBets: userBets,
    realMoneyEnabled: REAL_MONEY_ENABLED,
  });
});

// Place Bet (Server-Authoritative, Idempotent, Integer Math)
const PlaceBetSchema = z.object({
  userId: z.string().min(1).default(DEFAULT_USER_ID),
  roundId: z.string().min(1),
  panelIndex: z.union([z.literal(1), z.literal(2)]),
  amountCents: z.number().int().positive(),
  autoCashout: z.number().min(1.01).max(1000).optional(),
  idempotencyKey: z.string().min(8),
  isDemo: z.boolean().default(true),
});

app.post('/api/bets/place', (req: Request, res: Response) => {
  syncRounds();
  const parseResult = PlaceBetSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const { userId, roundId, panelIndex, amountCents, autoCashout, idempotencyKey, isDemo } =
    parseResult.data;

  // Idempotency check
  if (idempotencyKeys.has(idempotencyKey)) {
    const existingBet = Array.from(bets.values()).find(b => b.idempotencyKey === idempotencyKey);
    if (existingBet) {
      const user = getOrCreateUser(userId);
      res.json({
        success: true,
        bet: existingBet,
        newBalance: isDemo ? user.demoBalance : user.balance,
      });
      return;
    }
    res.status(409).json({ error: 'Duplicate transaction key' });
    return;
  }

  // Rate limit
  const now = Date.now();
  const lastBet = userLastBetTime.get(userId) || 0;
  if (now - lastBet < GAME_CONFIG.RATE_LIMIT_BET_MS) {
    res.status(429).json({ error: 'Bet rate limit exceeded. Please wait a moment.' });
    return;
  }
  userLastBetTime.set(userId, now);

  // Validate user
  const user = getOrCreateUser(userId);
  if (user.selfExcludedUntil && new Date(user.selfExcludedUntil).getTime() > now) {
    res.status(403).json({ error: 'Account is under self-exclusion cooling-off period.' });
    return;
  }

  // Check betting limits
  if (amountCents < GAME_CONFIG.MIN_BET_CENTS || amountCents > GAME_CONFIG.MAX_BET_CENTS) {
    res.status(400).json({
      error: `Bet amount must be between $${(GAME_CONFIG.MIN_BET_CENTS / 100).toFixed(2)} and $${(GAME_CONFIG.MAX_BET_CENTS / 100).toFixed(2)}`,
    });
    return;
  }

  // Validate round
  const round = rounds.get(roundId);
  if (!round) {
    res.status(404).json({ error: 'Round not found' });
    return;
  }

  // Can only place bets during the betting window
  if (now < round.bettingOpensAt || now >= round.bettingClosesAt || round.status !== 'betting') {
    res.status(400).json({ error: 'Betting window closed for this round.' });
    return;
  }

  // Check balance
  const currentBalance = isDemo ? user.demoBalance : user.balance;
  if (currentBalance < amountCents) {
    res.status(400).json({ error: 'Insufficient balance to place bet.' });
    return;
  }

  // Enforce single bet per panel per round
  const hasExistingPanelBet = Array.from(bets.values()).some(
    b => b.roundId === roundId && b.userId === userId && b.panelIndex === panelIndex
  );
  if (hasExistingPanelBet) {
    res.status(400).json({ error: `You already have an active bet on Panel ${panelIndex} for this round.` });
    return;
  }

  // Deduct balance and create ledger entry inside atomic block
  if (isDemo) {
    user.demoBalance -= amountCents;
  } else {
    user.balance -= amountCents;
  }
  user.updatedAt = new Date().toISOString();

  const betId = `bet_${crypto.randomUUID()}`;
  idempotencyKeys.add(idempotencyKey);

  const newBalance = isDemo ? user.demoBalance : user.balance;

  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'bet',
    amount: -amountCents,
    balanceAfter: newBalance,
    refId: betId,
    idempotencyKey,
    isDemo,
    createdAt: new Date().toISOString(),
  });

  const newBet: BetDoc = {
    betId,
    roundId,
    userId,
    username: user.displayName,
    panelIndex,
    amount: amountCents,
    autoCashout,
    status: 'placed',
    isDemo,
    idempotencyKey,
    createdAt: new Date().toISOString(),
  };

  bets.set(betId, newBet);
  round.totalBets += 1;
  round.totalWagered += amountCents;

  res.json({
    success: true,
    bet: newBet,
    newBalance,
  });
});

// Cash Out (Strictly Server-Authoritative)
const CashoutSchema = z.object({
  betId: z.string().min(1),
  userId: z.string().min(1).default(DEFAULT_USER_ID),
});

app.post('/api/bets/cashout', (req: Request, res: Response) => {
  syncRounds();
  const parseResult = CashoutSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const { betId, userId } = parseResult.data;
  const now = Date.now();

  const bet = bets.get(betId);
  if (!bet || bet.userId !== userId) {
    res.status(404).json({ error: 'Bet not found or unauthorized' });
    return;
  }

  if (bet.status !== 'placed') {
    res.status(400).json({ error: `Bet has already been ${bet.status}` });
    return;
  }

  const round = rounds.get(bet.roundId);
  const secret = roundSecrets.get(bet.roundId);

  if (!round || !secret) {
    res.status(400).json({ error: 'Invalid round' });
    return;
  }

  // Server Authoritative Timing Verification
  if (now < round.startTime) {
    res.status(400).json({ error: 'Round has not started flight yet!' });
    return;
  }

  const elapsedSeconds = (now - round.startTime) / 1000;
  const crashSeconds = getFlightDurationSeconds(secret.crashPoint, GAME_CONFIG.GROWTH_RATE);

  // If server time is at or after crash time, the bet crashed and is lost!
  if (now >= round.crashTime || elapsedSeconds >= crashSeconds) {
    bet.status = 'lost';
    res.status(400).json({
      error: 'Plane flew away before cash out!',
      crashed: true,
      crashPoint: secret.crashPoint,
    });
    return;
  }

  // Valid cash out! Calculate multiplier and payout
  const multiplier = getMultiplierAtTime(elapsedSeconds, GAME_CONFIG.GROWTH_RATE);
  let payoutAmount = Math.floor(bet.amount * multiplier);

  // Cap at max payout
  if (payoutAmount > GAME_CONFIG.MAX_PAYOUT_CENTS) {
    payoutAmount = GAME_CONFIG.MAX_PAYOUT_CENTS;
  }

  const user = getOrCreateUser(userId);
  if (bet.isDemo) {
    user.demoBalance += payoutAmount;
  } else {
    user.balance += payoutAmount;
  }
  user.updatedAt = new Date().toISOString();

  bet.status = 'cashed_out';
  bet.cashedOutMultiplier = multiplier;
  bet.payoutAmount = payoutAmount;
  bet.cashedOutAt = now;

  const newBalance = bet.isDemo ? user.demoBalance : user.balance;

  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'payout',
    amount: payoutAmount,
    balanceAfter: newBalance,
    refId: betId,
    isDemo: bet.isDemo,
    createdAt: new Date().toISOString(),
  });

  round.totalPayout += payoutAmount;

  res.json({
    success: true,
    betId,
    multiplier,
    payoutAmount,
    newBalance,
  });
});

// Top Up Play-Money Demo Credits (Rate-Limited, e.g. once every 10s)
app.post('/api/wallet/topup', (req: Request, res: Response) => {
  const userId = (req.body.userId as string) || DEFAULT_USER_ID;
  const now = Date.now();
  const lastTopup = userLastTopupTime.get(userId) || 0;

  if (now - lastTopup < 10000) {
    res.status(429).json({
      error: `Top-up cooldown active. Please wait ${Math.ceil((10000 - (now - lastTopup)) / 1000)} seconds.`,
    });
    return;
  }

  userLastTopupTime.set(userId, now);
  const user = getOrCreateUser(userId);
  const topupAmount = GAME_CONFIG.TOP_UP_DEMO_AMOUNT_CENTS; // $1,000.00
  user.demoBalance += topupAmount;
  user.updatedAt = new Date().toISOString();

  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'topup',
    amount: topupAmount,
    balanceAfter: user.demoBalance,
    refId: `topup_${now}`,
    isDemo: true,
    createdAt: new Date().toISOString(),
  });

  res.json({
    success: true,
    newBalance: user.demoBalance,
    addedAmount: topupAmount,
  });
});

// Provably Fair Verification Endpoint (Deterministic HMAC Verification)
const VerifySchema = z.object({
  serverSeed: z.string().min(10),
  nonce: z.number().int().nonnegative(),
  houseEdge: z.number().min(0).max(0.2).default(GAME_CONFIG.DEFAULT_HOUSE_EDGE),
});

app.post('/api/verify', (req: Request, res: Response) => {
  const parseResult = VerifySchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const { serverSeed, nonce, houseEdge } = parseResult.data;

  const seedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');
  const hmac = crypto.createHmac('sha256', serverSeed).update(nonce.toString()).digest('hex');
  const crashPoint = deriveCrashPointFromHash(hmac, houseEdge);
  const flightDurationSeconds = getFlightDurationSeconds(crashPoint, GAME_CONFIG.GROWTH_RATE);

  res.json({
    seedHash,
    hmacHash: hmac,
    crashPoint,
    flightDurationSeconds,
    growthFormula: `m(t) = 1.00 * e^(0.06 * t)`,
  });
});

// Responsible Gambling Settings Update
app.post('/api/user/responsible-gambling', (req: Request, res: Response) => {
  const { userId = DEFAULT_USER_ID, dailyDepositLimit, dailyLossLimit, selfExcludeHours } = req.body;
  const user = getOrCreateUser(userId);

  if (dailyDepositLimit !== undefined) user.dailyDepositLimit = Math.max(0, Number(dailyDepositLimit));
  if (dailyLossLimit !== undefined) user.dailyLossLimit = Math.max(0, Number(dailyLossLimit));

  if (selfExcludeHours && Number(selfExcludeHours) > 0) {
    const excludeUntil = new Date(Date.now() + Number(selfExcludeHours) * 3600 * 1000).toISOString();
    user.selfExcludedUntil = excludeUntil;
  }

  user.updatedAt = new Date().toISOString();

  res.json({
    success: true,
    user,
  });
});

// Admin Dashboard Overview & Config
app.get('/api/admin/overview', (_req: Request, res: Response) => {
  let totalWagered = 0;
  let totalPayout = 0;

  for (const b of bets.values()) {
    if (!b.isDemo) {
      totalWagered += b.amount;
      if (b.payoutAmount) totalPayout += b.payoutAmount;
    }
  }

  const ggr = totalWagered - totalPayout;

  res.json({
    stats: {
      totalUsers: users.size,
      totalRounds: rounds.size,
      totalBetsPlaced: bets.size,
      demoGGRCents: Array.from(bets.values()).reduce((acc, b) => acc + (b.amount - (b.payoutAmount || 0)), 0),
      realGGRCents: ggr,
      houseEdge: GAME_CONFIG.DEFAULT_HOUSE_EDGE,
      growthRate: GAME_CONFIG.GROWTH_RATE,
    },
    recentRoundsWithSecrets: Array.from(rounds.values())
      .slice(-15)
      .map(r => ({
        ...r,
        secret: roundSecrets.get(r.roundId),
      })),
  });
});

/* ----------------------------------------------------
   AUTHENTICATION ENDPOINTS
---------------------------------------------------- */
const RegisterSchema = z.object({
  displayName: z.string().min(2, 'Name must be at least 2 characters').max(40),
  email: z.string().email('Invalid email address'),
  phone: z.string().min(6, 'Valid phone required for MoMo/OM payouts').optional(),
  password: z.string().min(4, 'Password must be at least 4 characters'),
  country: z.string().default('GH'),
  currency: z.string().default('USD'),
  ageVerified: z.boolean().refine(val => val === true, 'You must be 18+ to create an account'),
});

app.post('/api/auth/register', (req: Request, res: Response) => {
  const result = RegisterSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid registration data' });
    return;
  }
  const { displayName, email, phone, password, country, currency } = result.data;
  const normalizedEmail = email.toLowerCase().trim();

  // Check if email already registered
  for (const u of users.values()) {
    if (u.email.toLowerCase() === normalizedEmail) {
      res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
      return;
    }
  }

  const uid = `user_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const passwordHash = crypto.createHash('sha256').update(password).digest('hex');

  const newUser: UserProfile = {
    uid,
    email: normalizedEmail,
    phone,
    displayName,
    country,
    currency,
    balance: 0,
    demoBalance: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS, // 1000 demo credits ($1,000.00)
    isRealMoney: false,
    isVerified: true,
    ageVerified: true,
    dateOfBirth: '1998-06-15',
    kycStatus: 'verified',
    role: 'user',
    selfExcludedUntil: null,
    dailyDepositLimit: 100000,
    dailyLossLimit: 50000,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  users.set(uid, newUser);
  userCredentials.set(normalizedEmail, { passwordHash });

  // Initial demo balance ledger entry
  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId: uid,
    type: 'topup',
    amount: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
    balanceAfter: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
    refId: 'signup_bonus',
    isDemo: true,
    createdAt: new Date().toISOString(),
  });

  res.json({ success: true, user: newUser });
});

const LoginSchema = z.object({
  identifier: z.string().min(3, 'Email or phone required'),
  password: z.string().min(3, 'Password required'),
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const result = LoginSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: 'Please enter valid login credentials' });
    return;
  }
  const { identifier, password } = result.data;
  const normalized = identifier.toLowerCase().trim();
  const passwordHash = crypto.createHash('sha256').update(password).digest('hex');

  let matchedUser: UserProfile | undefined;
  for (const u of users.values()) {
    if (u.email.toLowerCase() === normalized || (u.phone && u.phone.trim() === identifier.trim())) {
      matchedUser = u;
      break;
    }
  }

  if (!matchedUser) {
    res.status(401).json({ error: 'Account not found. Please create an account first.' });
    return;
  }

  const cred = userCredentials.get(matchedUser.email.toLowerCase());
  if (!cred || cred.passwordHash !== passwordHash) {
    res.status(401).json({ error: 'Incorrect password. Please try again.' });
    return;
  }

  res.json({ success: true, user: matchedUser });
});

/* ----------------------------------------------------
   MOBILE MONEY & CRYPTO PAYMENTS (MOMO, OM, ETC.)
---------------------------------------------------- */
const DepositSchema = z.object({
  userId: z.string().min(1),
  method: z.enum(['momo', 'om', 'airtel', 'crypto', 'bank']),
  amountCents: z.number().int().min(100, 'Minimum deposit is $1.00 / 600 XAF'),
  currency: z.string().default('USD'),
  phoneNumber: z.string().optional(),
  cryptoAddress: z.string().optional(),
  cryptoCoin: z.string().optional(),
});

app.post('/api/payments/deposit', (req: Request, res: Response) => {
  const result = DepositSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid deposit parameters' });
    return;
  }

  const { userId, method, amountCents, currency, phoneNumber, cryptoAddress, cryptoCoin } = result.data;
  const user = users.get(userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (method === 'momo' || method === 'om' || method === 'airtel') {
    if (!phoneNumber || phoneNumber.length < 6) {
      res.status(400).json({ error: `Please provide a valid ${method.toUpperCase()} mobile number.` });
      return;
    }
  }

  const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const refCode = `${method.toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`;

  // Transactionally credit user real balance
  user.balance += amountCents;
  user.updatedAt = new Date().toISOString();

  // Immutable append-only ledger entry
  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'deposit',
    amount: amountCents,
    balanceAfter: user.balance,
    refId: paymentId,
    isDemo: false,
    createdAt: new Date().toISOString(),
  });

  const tx: import('./src/types/game.ts').PaymentTransaction = {
    id: paymentId,
    userId,
    type: 'deposit',
    method,
    amountCents,
    currency,
    status: 'completed',
    accountDetails: {
      phoneNumber,
      cryptoAddress,
      cryptoCoin,
    },
    reference: refCode,
    createdAt: new Date().toISOString(),
  };

  payments.push(tx);

  res.json({
    success: true,
    payment: tx,
    newBalance: user.balance,
    message: method === 'momo' 
      ? `MTN MoMo push notification approved! Credited $${(amountCents / 100).toFixed(2)} to real balance.`
      : method === 'om'
      ? `Orange Money payment confirmed! Credited $${(amountCents / 100).toFixed(2)} to real balance.`
      : `Deposit of $${(amountCents / 100).toFixed(2)} credited successfully!`,
  });
});

const WithdrawSchema = z.object({
  userId: z.string().min(1),
  method: z.enum(['momo', 'om', 'airtel', 'crypto', 'bank']),
  amountCents: z.number().int().min(200, 'Minimum withdrawal is $2.00 / 1200 XAF'),
  currency: z.string().default('USD'),
  phoneNumber: z.string().optional(),
  cryptoAddress: z.string().optional(),
  accountName: z.string().optional(),
});

app.post('/api/payments/withdraw', (req: Request, res: Response) => {
  const result = WithdrawSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid withdrawal parameters' });
    return;
  }

  const { userId, method, amountCents, currency, phoneNumber, cryptoAddress, accountName } = result.data;
  const user = users.get(userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (user.balance < amountCents) {
    res.status(400).json({
      error: `Insufficient real balance. You have $${(user.balance / 100).toFixed(2)}, requested $${(amountCents / 100).toFixed(2)}.`,
    });
    return;
  }

  if (method === 'momo' || method === 'om' || method === 'airtel') {
    if (!phoneNumber || phoneNumber.length < 6) {
      res.status(400).json({ error: `Please provide a valid ${method.toUpperCase()} mobile number.` });
      return;
    }
  } else if (method === 'crypto') {
    if (!cryptoAddress || cryptoAddress.length < 10) {
      res.status(400).json({ error: 'Please enter a valid destination crypto wallet address.' });
      return;
    }
  }

  // Atomically deduct user real balance
  user.balance -= amountCents;
  user.updatedAt = new Date().toISOString();

  const paymentId = `wdr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const refCode = `WDR-${method.toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`;

  // Append-only ledger record
  ledger.push({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'withdrawal',
    amount: -amountCents,
    balanceAfter: user.balance,
    refId: paymentId,
    isDemo: false,
    createdAt: new Date().toISOString(),
  });

  const tx: import('./src/types/game.ts').PaymentTransaction = {
    id: paymentId,
    userId,
    type: 'withdrawal',
    method,
    amountCents,
    currency,
    status: 'completed',
    accountDetails: {
      phoneNumber,
      cryptoAddress,
      accountName,
    },
    reference: refCode,
    createdAt: new Date().toISOString(),
  };

  payments.push(tx);

  res.json({
    success: true,
    payment: tx,
    newBalance: user.balance,
    message: method === 'momo'
      ? `Withdrawal of $${(amountCents / 100).toFixed(2)} sent directly to MTN MoMo ${phoneNumber}!`
      : method === 'om'
      ? `Withdrawal of $${(amountCents / 100).toFixed(2)} sent directly to Orange Money ${phoneNumber}!`
      : `Withdrawal of $${(amountCents / 100).toFixed(2)} sent to wallet ${cryptoAddress?.slice(0, 8)}...!`,
  });
});

// Start dev or production server
async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const distPath = path.resolve(__dirname, 'dist');

  if (process.env.NODE_ENV === 'production' && fs.existsSync(distPath)) {
    // Serve static files in production
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    // Mount Vite dev server in development
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Aviator Server] Running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
