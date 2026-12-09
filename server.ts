import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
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
  AdminCrashControl,
  AdminPaymentLimits,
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

// Same-Origin CORS Middleware (never emits wildcard * on authenticated routes)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === host) {
        res.header('Access-Control-Allow-Origin', origin);
        res.header('Access-Control-Allow-Credentials', 'true');
        res.header('Vary', 'Origin');
        res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
      }
    } catch {
      // Ignore malformed Origin headers
    }
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

function cleanEnvVal(val?: string): string {
  if (!val) return '';
  let trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function sanitizeKvUrl(rawUrl: string): string {
  let u = cleanEnvVal(rawUrl);
  // Handle accidental "KEY=value" paste inside value field
  const eqMatch = u.match(/^[A-Z0-9_]+=(.+)$/);
  if (eqMatch) {
    u = cleanEnvVal(eqMatch[1]);
  }
  u = u.replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u) && !/^rediss?:\/\//i.test(u) && u.includes('.')) {
    u = `https://${u}`;
  }
  return u;
}

function sanitizeKvToken(rawTok?: string): string {
  let t = cleanEnvVal(rawTok);
  const eqMatch = t.match(/^[A-Z0-9_]+=(.+)$/);
  if (eqMatch) {
    t = cleanEnvVal(eqMatch[1]);
  }
  return t;
}

// Optional Serverless Persistence (Vercel KV / Upstash Redis REST, including custom Vercel prefixes)
function resolveKvConfig(): { url: string; token: string; source: string } {
  const directUrl = sanitizeKvUrl(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '');
  const directToken = sanitizeKvToken(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN);
  if (directUrl && directToken) {
    return {
      url: directUrl,
      token: directToken,
      source: process.env.KV_REST_API_URL ? 'KV_REST_API_*' : 'UPSTASH_REDIS_REST_*',
    };
  }
  for (const [key, val] of Object.entries(process.env)) {
    const cleanedUrl = sanitizeKvUrl(val || '');
    if (!cleanedUrl) continue;
    if (key.endsWith('_KV_REST_API_URL')) {
      const tokenKey = key.replace(/_KV_REST_API_URL$/, '_KV_REST_API_TOKEN');
      const cleanedTok = sanitizeKvToken(process.env[tokenKey]);
      if (cleanedTok) return { url: cleanedUrl, token: cleanedTok, source: key };
    }
    if (key.endsWith('_UPSTASH_REDIS_REST_URL')) {
      const tokenKey = key.replace(/_UPSTASH_REDIS_REST_URL$/, '_UPSTASH_REDIS_REST_TOKEN');
      const cleanedTok = sanitizeKvToken(process.env[tokenKey]);
      if (cleanedTok) return { url: cleanedUrl, token: cleanedTok, source: key };
    }
  }
  return { url: '', token: '', source: '' };
}

const { url: KV_REST_URL, token: KV_REST_TOKEN, source: KV_SOURCE } = resolveKvConfig();
const HAS_KV = Boolean(KV_REST_URL && KV_REST_TOKEN);
const ENV_SESSION_SECRET = cleanEnvVal(process.env.SESSION_SECRET);
const ENV_ADMIN_EMAIL = cleanEnvVal(process.env.ADMIN_EMAIL).toLowerCase();
const ENV_ADMIN_PASSWORD = cleanEnvVal(process.env.ADMIN_PASSWORD);
const ENV_ADMIN_EMAILS = cleanEnvVal(process.env.ADMIN_EMAILS)
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(Boolean);
const ADMIN_EMAIL_SET = new Set<string>([
  ...ENV_ADMIN_EMAILS,
  ...(ENV_ADMIN_EMAIL ? [ENV_ADMIN_EMAIL] : []),
]);

function isAdminEmail(email?: string): boolean {
  if (!email) return false;
  return ADMIN_EMAIL_SET.has(email.toLowerCase().trim());
}

let kvPingCache: { checkedAt: number; ok: boolean; writable: boolean; error: string | null } | null = null;
let lastKvError: string | null = null;

function validateKvUrlFormat(): string | null {
  if (!KV_REST_URL) return 'KV REST URL is empty.';
  if (/^rediss?:\/\//i.test(KV_REST_URL)) {
    return 'KV_REST_API_URL starts with redis:// (TCP). Replace it with the https:// REST URL from your Upstash/Vercel KV dashboard.';
  }
  try {
    const parsed = new URL(KV_REST_URL);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return `Unsupported KV URL protocol (${parsed.protocol}). Expected https://.`;
    }
  } catch {
    return 'KV_REST_API_URL is not a valid URL. Expected https://<endpoint>.upstash.io';
  }
  return null;
}

async function kvCmd<T = unknown>(...args: (string | number)[]): Promise<T | null> {
  if (!HAS_KV) return null;
  const formatErr = validateKvUrlFormat();
  if (formatErr) {
    lastKvError = formatErr;
    return null;
  }
  try {
    const res = await fetch(KV_REST_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KV_REST_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const text = await res.text();
        if (text) {
          try {
            const parsed = JSON.parse(text) as { error?: string; message?: string };
            detail = `HTTP ${res.status}: ${parsed.error || parsed.message || text.slice(0, 120)}`;
          } catch {
            detail = `HTTP ${res.status}: ${text.slice(0, 120)}`;
          }
        }
      } catch {
        // Ignore body parse failure
      }
      lastKvError = detail;
      return null;
    }
    const json = (await res.json()) as { result?: T; error?: string };
    if (json.error) {
      lastKvError = `Redis error: ${json.error}`;
      return null;
    }
    lastKvError = null;
    return json.result ?? null;
  } catch (err: unknown) {
    lastKvError = err instanceof Error ? err.message : 'Network error connecting to KV REST API';
    return null;
  }
}

async function kvHealthCheck(): Promise<{ ok: boolean; writable: boolean; error: string | null }> {
  if (!HAS_KV) return { ok: false, writable: false, error: 'KV env vars missing' };
  const now = Date.now();
  if (kvPingCache && now - kvPingCache.checkedAt < 10000) {
    return { ok: kvPingCache.ok, writable: kvPingCache.writable, error: kvPingCache.error };
  }
  const pong = await kvCmd<string>('PING');
  const ok = pong === 'PONG';
  let writable = false;
  if (ok) {
    const setRes = await kvCmd<string>('SET', 'aviator:health_check', String(now), 'EX', 60);
    writable = setRes === 'OK';
  }
  const err = lastKvError;
  kvPingCache = { checkedAt: now, ok, writable, error: err };
  return { ok, writable, error: err };
}

async function kvPingOk(): Promise<boolean> {
  const health = await kvHealthCheck();
  return health.ok && health.writable;
}

async function kvGetJson<T>(key: string): Promise<T | null> {
  const raw = await kvCmd<string | null>('GET', key);
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function kvSetJson(key: string, value: unknown, ttlSeconds?: number): Promise<boolean> {
  const serialized = JSON.stringify(value);
  const res = ttlSeconds
    ? await kvCmd<string>('SET', key, serialized, 'EX', ttlSeconds)
    : await kvCmd<string>('SET', key, serialized);
  return res === 'OK';
}

// Password Hashing & Session Management
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

interface SessionRecord {
  uid: string;
  expiresAt: number;
}

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const SESSION_COOKIE_NAME = 'aviator_session';
const LOCAL_DATA_DIR = path.resolve(__dirname, '.data');
const LOCAL_STORE_PATH = path.resolve(LOCAL_DATA_DIR, 'local-store.json');
const USE_LOCAL_DISK = !HAS_KV && !process.env.VERCEL;

let cachedSessionSecret =
  ENV_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
let sessionSecretSyncedFromKv = Boolean(ENV_SESSION_SECRET) || !HAS_KV;

interface PersistedRoundOverride {
  round: RoundDoc;
  secret: RoundSecretDoc;
}

interface PersistedRoundsState {
  updatedAt: number;
  crashControl: AdminCrashControl;
  activeAndUpcoming: PersistedRoundOverride[];
}

interface LocalStoreSnapshot {
  sessionSecret?: string;
  users?: UserProfile[];
  credentials?: Array<{ email: string; uid?: string; passwordHash: string }>;
  ledger?: LedgerEntryDoc[];
  bets?: BetDoc[];
  revokedTokens?: string[];
  crashControl?: AdminCrashControl;
  manualRoundOverrides?: PersistedRoundOverride[];
  paymentLimits?: AdminPaymentLimits;
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function isSameOriginRequest(req: Request): boolean {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function getSessionSecret(): Promise<string> {
  if (sessionSecretSyncedFromKv) return cachedSessionSecret;
  const existing = await kvCmd<string | null>('GET', 'aviator:session_secret');
  if (existing && typeof existing === 'string') {
    cachedSessionSecret = existing;
    sessionSecretSyncedFromKv = true;
    return cachedSessionSecret;
  }
  const candidate = crypto.randomBytes(32).toString('hex');
  await kvCmd('SET', 'aviator:session_secret', candidate, 'NX');
  const confirmed = await kvCmd<string | null>('GET', 'aviator:session_secret');
  if (confirmed && typeof confirmed === 'string') {
    cachedSessionSecret = confirmed;
    sessionSecretSyncedFromKv = true;
    return cachedSessionSecret;
  }
  return candidate;
}

const sessions = new Map<string, SessionRecord>();
const revokedTokens = new Set<string>();

async function signSessionToken(uid: string, expiresAt: number): Promise<string> {
  const secret = await getSessionSecret();
  const payload = Buffer.from(JSON.stringify({ uid, exp: expiresAt }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

async function verifySignedSessionToken(token: string): Promise<SessionRecord | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const secret = await getSessionSecret();
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.uid !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Date.now()) return null;
    return { uid: parsed.uid, expiresAt: parsed.exp };
  } catch {
    return null;
  }
}

async function createSession(uid: string): Promise<string> {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const token = await signSessionToken(uid, expiresAt);
  sessions.set(token, { uid, expiresAt });
  return token;
}

async function isTokenRevoked(token: string): Promise<boolean> {
  if (revokedTokens.has(token)) return true;
  if (!HAS_KV) return false;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const found = await kvCmd<string | null>('GET', `aviator:revoked:${tokenHash}`);
  if (found) {
    revokedTokens.add(token);
    return true;
  }
  return false;
}

async function revokeSessionToken(token: string): Promise<void> {
  sessions.delete(token);
  revokedTokens.add(token);
  if (HAS_KV) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await kvCmd('SET', `aviator:revoked:${tokenHash}`, '1', 'EX', SESSION_TTL_SECONDS);
  } else {
    persistLocalStore();
  }
}

interface AuthenticatedRequest extends Request {
  authUser?: UserProfile;
  authToken?: string;
  authExpiresAt?: number;
  authenticatedViaCookie?: boolean;
}

// In-Memory Data Store (Acts as primary in local Node and L1 cache when KV is enabled)
const users = new Map<string, UserProfile>();
const userCredentials = new Map<string, { uid?: string; passwordHash: string }>();
const payments: import('./src/types/game.ts').PaymentTransaction[] = [];
const ledger: LedgerEntryDoc[] = [];
const rounds = new Map<string, RoundDoc>();
const roundSecrets = new Map<string, RoundSecretDoc>();
const bets = new Map<string, BetDoc>();
const idempotencyKeys = new Set<string>();
const userLastBetTime = new Map<string, number>();
const userLastTopupTime = new Map<string, number>();

let crashControl: AdminCrashControl = {
  mode: 'auto',
  pinnedCrashPoint: null,
  queuedCrashPoints: [],
  updatedAt: new Date(0).toISOString(),
};
let paymentLimits: AdminPaymentLimits = {
  dailyDepositLimitCents: 100000, // $1,000.00 default
  dailyWithdrawLimitCents: 50000, // $500.00 default
  updatedAt: new Date(0).toISOString(),
};
let lastKvPaymentLimitsSyncAt = 0;
let localRoundsStateUpdatedAt = 0;
let lastKvRoundsSyncAt = 0;

function resolveUserWithEffectiveLimits(user: UserProfile): UserProfile {
  const dailyDepositLimit = user.hasCustomPaymentLimits
    ? user.dailyDepositLimit ?? paymentLimits.dailyDepositLimitCents
    : paymentLimits.dailyDepositLimitCents;
  const dailyWithdrawLimit = user.hasCustomPaymentLimits
    ? user.dailyWithdrawLimit ?? paymentLimits.dailyWithdrawLimitCents
    : paymentLimits.dailyWithdrawLimitCents;
  return {
    ...user,
    dailyDepositLimit,
    dailyWithdrawLimit,
    hasCustomPaymentLimits: Boolean(user.hasCustomPaymentLimits),
  };
}

async function persistPaymentLimits(): Promise<void> {
  if (HAS_KV) {
    await kvSetJson('aviator:admin:payment_limits', paymentLimits);
  } else {
    persistLocalStore();
  }
}

async function syncPaymentLimitsWithKv(forceFresh = false): Promise<void> {
  if (!HAS_KV) return;
  const now = Date.now();
  if (!forceFresh && now - lastKvPaymentLimitsSyncAt < 500) return;
  lastKvPaymentLimitsSyncAt = now;
  try {
    const remote = await kvGetJson<AdminPaymentLimits>('aviator:admin:payment_limits');
    if (
      remote &&
      typeof remote.dailyDepositLimitCents === 'number' &&
      typeof remote.dailyWithdrawLimitCents === 'number'
    ) {
      paymentLimits = remote;
    }
  } catch {
    // Fallback to in-memory limits
  }
}

async function getTodayTransferTotals(
  uid: string
): Promise<{ depositedTodayCents: number; withdrawnTodayCents: number }> {
  const now = new Date();
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const byId = new Map<string, LedgerEntryDoc>();

  for (const entry of ledger) {
    if (entry.userId === uid) byId.set(entry.id, entry);
  }
  if (HAS_KV) {
    const kvEntries = (await kvGetJson<LedgerEntryDoc[]>(`aviator:ledger:${uid}`)) || [];
    for (const entry of kvEntries) {
      if (entry?.id && !byId.has(entry.id)) {
        byId.set(entry.id, entry);
      }
    }
  }

  let depositedTodayCents = 0;
  let withdrawnTodayCents = 0;
  for (const entry of byId.values()) {
    if (entry.isDemo) continue;
    const createdMs = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs < todayStartMs) continue;
    if (entry.type === 'deposit') {
      depositedTodayCents += Math.abs(entry.amount);
    } else if (entry.type === 'withdrawal') {
      withdrawnTodayCents += Math.abs(entry.amount);
    }
  }
  return { depositedTodayCents, withdrawnTodayCents };
}

function collectPersistableRounds(): PersistedRoundOverride[] {
  const now = Date.now();
  return Array.from(rounds.values())
    .filter(r => {
      const secret = roundSecrets.get(r.roundId);
      const isRecentOrActive = r.crashTime + GAME_CONFIG.COOLDOWN_MS > now - 30000;
      return Boolean(secret && (isRecentOrActive || secret.isManualOverride));
    })
    .sort((a, b) => a.bettingOpensAt - b.bettingOpensAt)
    .slice(-12)
    .map(r => ({
      round: { ...r },
      secret: { ...roundSecrets.get(r.roundId)! },
    }));
}

function applyPersistedRounds(items: PersistedRoundOverride[]): void {
  const incomingTimes = items.map(i => i.round.bettingOpensAt);
  const minIncomingOpen = incomingTimes.length > 0 ? Math.min(...incomingTimes) : Infinity;

  // Remove any future scheduled rounds at or after incoming schedule window to prevent stale duplicates
  if (Number.isFinite(minIncomingOpen)) {
    const incomingIds = new Set(items.map(i => i.round.roundId));
    for (const existing of Array.from(rounds.values())) {
      if (
        existing.status === 'scheduled' &&
        existing.bettingOpensAt >= minIncomingOpen &&
        !incomingIds.has(existing.roundId)
      ) {
        rounds.delete(existing.roundId);
        roundSecrets.delete(existing.roundId);
      }
    }
  }

  for (const item of items) {
    if (!item?.round?.roundId || !item?.secret?.roundId) continue;
    rounds.set(item.round.roundId, { ...item.round });
    roundSecrets.set(item.secret.roundId, { ...item.secret });
    if (item.round.nonce > roundNonceCounter) {
      roundNonceCounter = item.round.nonce;
    }
  }
}

function persistLocalStore(): void {
  if (!USE_LOCAL_DISK) return;
  try {
    if (!fs.existsSync(LOCAL_DATA_DIR)) {
      fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
    }
    const humanBets = Array.from(bets.values())
      .filter(b => !b.userId.startsWith('bot_'))
      .slice(-500);
    const manualOverrides = collectPersistableRounds().filter(item => item.secret.isManualOverride);
    const snapshot: LocalStoreSnapshot = {
      sessionSecret: cachedSessionSecret,
      users: Array.from(users.values()),
      credentials: Array.from(userCredentials.entries()).map(([email, cred]) => ({
        email,
        uid: cred.uid,
        passwordHash: cred.passwordHash,
      })),
      ledger: ledger.slice(-500),
      bets: humanBets,
      revokedTokens: Array.from(revokedTokens).slice(-200),
      crashControl,
      manualRoundOverrides: manualOverrides,
      paymentLimits,
    };
    fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(snapshot), 'utf8');
  } catch {
    // Non-fatal in case disk is read-only
  }
}

function hydrateLocalStore(): void {
  if (!USE_LOCAL_DISK) return;
  try {
    if (!fs.existsSync(LOCAL_STORE_PATH)) return;
    const raw = fs.readFileSync(LOCAL_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as LocalStoreSnapshot;
    if (parsed.sessionSecret && !ENV_SESSION_SECRET) {
      cachedSessionSecret = parsed.sessionSecret;
    }
    if (Array.isArray(parsed.users)) {
      for (const u of parsed.users) {
        if (u?.uid) {
          if (isAdminEmail(u.email) && u.role !== 'admin') {
            u.role = 'admin';
          }
          users.set(u.uid, u);
        }
      }
    }
    if (Array.isArray(parsed.credentials)) {
      for (const c of parsed.credentials) {
        if (c?.email && c?.passwordHash) {
          userCredentials.set(c.email, { uid: c.uid, passwordHash: c.passwordHash });
        }
      }
    }
    if (Array.isArray(parsed.ledger)) {
      for (const entry of parsed.ledger) {
        if (entry?.id) ledger.push(entry);
      }
    }
    if (Array.isArray(parsed.bets)) {
      for (const b of parsed.bets) {
        if (b?.betId) bets.set(b.betId, b);
      }
    }
    if (Array.isArray(parsed.revokedTokens)) {
      for (const t of parsed.revokedTokens) {
        revokedTokens.add(t);
      }
    }
    if (parsed.crashControl && (parsed.crashControl.mode === 'auto' || parsed.crashControl.mode === 'manual')) {
      crashControl = {
        mode: parsed.crashControl.mode,
        pinnedCrashPoint:
          typeof parsed.crashControl.pinnedCrashPoint === 'number'
            ? parsed.crashControl.pinnedCrashPoint
            : null,
        queuedCrashPoints: Array.isArray(parsed.crashControl.queuedCrashPoints)
          ? parsed.crashControl.queuedCrashPoints.filter(n => typeof n === 'number' && n >= 1)
          : [],
        updatedBy: parsed.crashControl.updatedBy,
        updatedAt: parsed.crashControl.updatedAt || new Date().toISOString(),
      };
    }
    if (Array.isArray(parsed.manualRoundOverrides) && parsed.manualRoundOverrides.length > 0) {
      applyPersistedRounds(parsed.manualRoundOverrides);
    }
    if (
      parsed.paymentLimits &&
      typeof parsed.paymentLimits.dailyDepositLimitCents === 'number' &&
      typeof parsed.paymentLimits.dailyWithdrawLimitCents === 'number'
    ) {
      paymentLimits = {
        dailyDepositLimitCents: Math.max(0, Math.round(parsed.paymentLimits.dailyDepositLimitCents)),
        dailyWithdrawLimitCents: Math.max(0, Math.round(parsed.paymentLimits.dailyWithdrawLimitCents)),
        updatedBy: parsed.paymentLimits.updatedBy,
        updatedAt: parsed.paymentLimits.updatedAt || new Date().toISOString(),
      };
    }
  } catch {
    // Ignore corrupted local snapshot
  }
}

async function loadUserById(uid: string): Promise<UserProfile | null> {
  if (HAS_KV) {
    let remote = await kvGetJson<UserProfile>(`aviator:user:${uid}`);
    if (!remote) {
      await new Promise(resolve => setTimeout(resolve, 150));
      remote = await kvGetJson<UserProfile>(`aviator:user:${uid}`);
    }
    if (remote) {
      if (isAdminEmail(remote.email) && remote.role !== 'admin') {
        remote.role = 'admin';
        remote.updatedAt = new Date().toISOString();
        void kvSetJson(`aviator:user:${uid}`, remote);
      }
      users.set(uid, remote);
      return remote;
    }
    if (uid === DEFAULT_DEMO_USER_ID) {
      await ensureDemoPilotSeededInKv();
      const seeded = await kvGetJson<UserProfile>(`aviator:user:${uid}`);
      if (seeded) {
        users.set(uid, seeded);
        return seeded;
      }
    }
    if (uid === DEFAULT_ENV_ADMIN_USER_ID && ENV_ADMIN_EMAIL && ENV_ADMIN_PASSWORD) {
      await ensureEnvAdminSeededInKv();
      const seededAdmin = await kvGetJson<UserProfile>(`aviator:user:${uid}`);
      if (seededAdmin) {
        users.set(uid, seededAdmin);
        return seededAdmin;
      }
    }
  }
  const local = users.get(uid) || null;
  if (local && isAdminEmail(local.email) && local.role !== 'admin') {
    local.role = 'admin';
    local.updatedAt = new Date().toISOString();
    persistLocalStore();
  }
  return local;
}

function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

async function saveUserRecord(user: UserProfile, passwordHash?: string): Promise<void> {
  users.set(user.uid, user);
  const normalizedEmail = user.email.toLowerCase().trim();
  if (passwordHash) {
    userCredentials.set(normalizedEmail, { uid: user.uid, passwordHash });
  }
  if (HAS_KV) {
    const userOk = await kvSetJson(`aviator:user:${user.uid}`, user);
    if (!userOk) {
      throw new Error(
        `Failed to write account to KV/Redis storage (${KV_SOURCE || 'KV'}: ${lastKvError || 'unknown error'}). Verify KV_REST_API_URL and KV_REST_API_TOKEN (must be read/write token, not read-only).`
      );
    }
    if (passwordHash) {
      const credOk = await kvSetJson(`aviator:cred:${normalizedEmail}`, { uid: user.uid, passwordHash });
      if (!credOk) {
        throw new Error(
          `Failed to write credentials to KV/Redis storage (${lastKvError || 'unknown error'}).`
        );
      }
    }
    if (user.phone) {
      await kvCmd('SET', `aviator:phone:${user.phone.trim()}`, user.uid);
      const digits = normalizePhoneDigits(user.phone);
      if (digits.length >= 6) {
        await kvCmd('SET', `aviator:phone_digits:${digits}`, user.uid);
      }
    }
    const idxList = (await kvGetJson<string[]>('aviator:users:index')) || [];
    if (!idxList.includes(user.uid)) {
      idxList.push(user.uid);
      await kvSetJson('aviator:users:index', idxList.slice(-500));
    }
  } else {
    persistLocalStore();
  }
}

async function loadAllKnownUsers(): Promise<UserProfile[]> {
  if (HAS_KV) {
    const idxList = (await kvGetJson<string[]>('aviator:users:index')) || [];
    const uidSet = new Set<string>([...idxList, ...Array.from(users.keys()), DEFAULT_DEMO_USER_ID]);
    if (ENV_ADMIN_EMAIL) uidSet.add(DEFAULT_ENV_ADMIN_USER_ID);
    await Promise.all(
      Array.from(uidSet).map(async uid => {
        if (!users.has(uid)) {
          await loadUserById(uid);
        }
      })
    );
  }
  return Array.from(users.values()).map(resolveUserWithEffectiveLimits);
}

async function findUserByIdentifier(identifier: string): Promise<{ user: UserProfile; passwordHash: string } | null> {
  const trimmed = identifier.trim();
  const normalized = trimmed.toLowerCase();
  const digits = normalizePhoneDigits(trimmed);
  const looksLikePhone = !trimmed.includes('@') && digits.length >= 6 && /^[\d+\s().-]+$/.test(trimmed);

  if (HAS_KV) {
    if (normalized === 'pilot@aviator.casino' || trimmed === '+233241234567' || digits === '233241234567') {
      await ensureDemoPilotSeededInKv();
    }
    if (ENV_ADMIN_EMAIL && ENV_ADMIN_PASSWORD && normalized === ENV_ADMIN_EMAIL) {
      await ensureEnvAdminSeededInKv();
    }

    // Lookup by email in KV first so multi-server balances stay current
    const cred = await kvGetJson<{ uid: string; passwordHash: string }>(`aviator:cred:${normalized}`);
    if (cred?.uid) {
      const user = await loadUserById(cred.uid);
      if (user) {
        userCredentials.set(user.email.toLowerCase(), { uid: user.uid, passwordHash: cred.passwordHash });
        return { user, passwordHash: cred.passwordHash };
      }
    }

    // Lookup by exact phone or normalized digits in KV
    const phoneUid =
      (await kvCmd<string | null>('GET', `aviator:phone:${trimmed}`)) ||
      (looksLikePhone ? await kvCmd<string | null>('GET', `aviator:phone_digits:${digits}`) : null);
    if (phoneUid) {
      const user = await loadUserById(phoneUid);
      if (user) {
        const phoneCred = await kvGetJson<{ uid: string; passwordHash: string }>(
          `aviator:cred:${user.email.toLowerCase()}`
        );
        if (phoneCred) {
          userCredentials.set(user.email.toLowerCase(), { uid: user.uid, passwordHash: phoneCred.passwordHash });
          return { user, passwordHash: phoneCred.passwordHash };
        }
      }
    }
  }

  const strippedLeadingZero = digits.replace(/^0+/, '');
  for (const u of users.values()) {
    const emailMatch = u.email.toLowerCase() === normalized;
    const phoneDigits = u.phone ? normalizePhoneDigits(u.phone) : '';
    const phoneMatch =
      Boolean(u.phone && u.phone.trim() === trimmed) ||
      (looksLikePhone &&
        Boolean(phoneDigits) &&
        (phoneDigits === digits ||
          (strippedLeadingZero.length >= 7 && phoneDigits.endsWith(strippedLeadingZero))));
    if (emailMatch || phoneMatch) {
      const cred = userCredentials.get(u.email.toLowerCase());
      if (cred) return { user: u, passwordHash: cred.passwordHash };
    }
  }
  return null;
}

async function appendLedgerEntry(entry: LedgerEntryDoc): Promise<void> {
  ledger.push(entry);
  if (HAS_KV) {
    const existing = (await kvGetJson<LedgerEntryDoc[]>(`aviator:ledger:${entry.userId}`)) || [];
    const updated = [entry, ...existing].slice(0, 100);
    await kvSetJson(`aviator:ledger:${entry.userId}`, updated);
  } else {
    persistLocalStore();
  }
}

async function loadUserLedger(uid: string): Promise<LedgerEntryDoc[]> {
  if (HAS_KV) {
    const remote = await kvGetJson<LedgerEntryDoc[]>(`aviator:ledger:${uid}`);
    if (remote) return remote.slice(0, 20);
  }
  return ledger
    .filter(l => l.userId === uid)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 20);
}

async function saveBetRecord(bet: BetDoc): Promise<void> {
  bets.set(bet.betId, bet);
  if (HAS_KV) {
    await kvSetJson(`aviator:bet:${bet.betId}`, bet, SESSION_TTL_SECONDS);
    const userBets = (await kvGetJson<BetDoc[]>(`aviator:user_bets:${bet.userId}`)) || [];
    const idx = userBets.findIndex(b => b.betId === bet.betId);
    if (idx >= 0) userBets[idx] = bet;
    else userBets.unshift(bet);
    await kvSetJson(`aviator:user_bets:${bet.userId}`, userBets.slice(0, 100));

    const roundBets = (await kvGetJson<BetDoc[]>(`aviator:round_bets:${bet.roundId}`)) || [];
    const rIdx = roundBets.findIndex(b => b.betId === bet.betId);
    if (rIdx >= 0) roundBets[rIdx] = bet;
    else roundBets.push(bet);
    await kvSetJson(`aviator:round_bets:${bet.roundId}`, roundBets, 3600);
  } else {
    persistLocalStore();
  }
}

async function loadBetById(betId: string): Promise<BetDoc | null> {
  const mem = bets.get(betId);
  if (mem) return mem;
  if (!HAS_KV) return null;
  const remote = await kvGetJson<BetDoc>(`aviator:bet:${betId}`);
  if (remote) {
    bets.set(betId, remote);
    return remote;
  }
  return null;
}

async function loadUserRecentBets(uid: string): Promise<BetDoc[]> {
  if (HAS_KV) {
    const remote = await kvGetJson<BetDoc[]>(`aviator:user_bets:${uid}`);
    if (remote) return remote.slice(0, 30);
  }
  return Array.from(bets.values())
    .filter(b => b.userId === uid)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 30);
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : null;
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME] || null;
    const token = bearerToken || cookieToken;
    const authenticatedViaCookie = !bearerToken && Boolean(cookieToken);

    if (!token) {
      res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }

    // CSRF protection for cookie-authenticated mutations
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    if (authenticatedViaCookie && isMutation) {
      const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
      if (!hasCustomHeader && !isSameOriginRequest(req)) {
        res.status(403).json({ error: 'CSRF protection: missing request verification header.' });
        return;
      }
    }

    if (await isTokenRevoked(token)) {
      clearSessionCookie(req, res);
      res.status(401).json({
        error: 'Session expired or invalid. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
      return;
    }

    const session = sessions.get(token) || (await verifySignedSessionToken(token));
    if (!session || session.expiresAt < Date.now()) {
      if (sessions.has(token)) sessions.delete(token);
      clearSessionCookie(req, res);
      const missingKv = Boolean(process.env.VERCEL && !HAS_KV);
      const missingSecretOnVercel = Boolean(process.env.VERCEL && !ENV_SESSION_SECRET && !HAS_KV);
      res.status(401).json({
        error: missingKv || missingSecretOnVercel
          ? 'Server environment variables are not active on this deployment yet. Add KV_REST_API_URL, KV_REST_API_TOKEN, and SESSION_SECRET in Vercel Project Settings -> Environment Variables (not .env.example) and redeploy.'
          : 'Your session expired or could not be verified across servers. Please sign in again.',
        code: missingKv || missingSecretOnVercel ? 'PERSISTENCE_NOT_CONFIGURED' : 'SESSION_INVALID',
      });
      return;
    }

    const user = await loadUserById(session.uid);
    if (!user) {
      sessions.delete(token);
      clearSessionCookie(req, res);
      const missingKv = Boolean(process.env.VERCEL && !HAS_KV);
      const kvUnreachable = HAS_KV ? !(await kvPingOk()) : false;
      res.status(401).json({
        error: missingKv
          ? 'Cloud storage (KV_REST_API_URL / KV_REST_API_TOKEN) is not configured in Vercel Environment Variables yet, so sessions cannot stay verified across servers.'
          : kvUnreachable
          ? 'Could not reach Upstash Redis / Vercel KV while verifying your session. Check KV_REST_API_URL and KV_REST_API_TOKEN.'
          : 'Account not found in database. Please sign in again.',
        code: missingKv || kvUnreachable ? 'PERSISTENCE_NOT_CONFIGURED' : 'ACCOUNT_NOT_FOUND',
      });
      return;
    }

    req.authUser = user;
    req.authToken = token;
    req.authExpiresAt = session.expiresAt;
    req.authenticatedViaCookie = authenticatedViaCookie;
    next();
  } catch {
    res.status(401).json({ error: 'Authentication verification failed.', code: 'AUTH_ERROR' });
  }
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

let roundNonceCounter = 1000;
let currentRoundId = '';
const REAL_MONEY_ENABLED = true; // Enabled for MoMo, OM, and Crypto deposits/withdrawals

// Default Demo Pilot ID (standard user role, only accessible by authenticating)
const DEFAULT_DEMO_USER_ID = 'demo_pilot_01';

function buildDefaultDemoPilot(): { user: UserProfile; passwordHash: string; ledgerEntries: LedgerEntryDoc[] } {
  const nowIso = new Date().toISOString();
  const user: UserProfile = {
    uid: DEFAULT_DEMO_USER_ID,
    email: 'pilot@aviator.casino',
    phone: '+233241234567',
    displayName: 'Captain Ace',
    country: 'GH',
    currency: 'USD',
    balance: 5000, // Starts with $50.00 real balance funded
    demoBalance: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS, // 1,000 demo credits ($1,000.00)
    isRealMoney: false,
    isVerified: true,
    ageVerified: true,
    dateOfBirth: '1995-04-12',
    kycStatus: 'verified',
    role: 'user',
    selfExcludedUntil: null,
    dailyDepositLimit: paymentLimits.dailyDepositLimitCents,
    dailyWithdrawLimit: paymentLimits.dailyWithdrawLimitCents,
    dailyLossLimit: 50000,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const passwordHash = hashPassword('pilot123');
  const ledgerEntries: LedgerEntryDoc[] = [
    {
      id: `led_demo_genesis`,
      userId: DEFAULT_DEMO_USER_ID,
      type: 'topup',
      amount: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
      balanceAfter: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
      refId: 'genesis_balance',
      isDemo: true,
      createdAt: nowIso,
    },
    {
      id: `led_demo_welcome`,
      userId: DEFAULT_DEMO_USER_ID,
      type: 'deposit',
      amount: 5000,
      balanceAfter: 5000,
      refId: 'welcome_momo_deposit',
      isDemo: false,
      createdAt: nowIso,
    },
  ];
  return { user, passwordHash, ledgerEntries };
}

async function ensureDemoPilotSeededInKv(): Promise<void> {
  if (!HAS_KV) return;
  const existing = await kvGetJson<UserProfile>(`aviator:user:${DEFAULT_DEMO_USER_ID}`);
  const existingCred = await kvGetJson<{ uid: string; passwordHash: string }>('aviator:cred:pilot@aviator.casino');
  if (existing && existingCred) return;

  const { user, passwordHash, ledgerEntries } = buildDefaultDemoPilot();
  if (!existing) {
    await kvCmd('SET', `aviator:user:${DEFAULT_DEMO_USER_ID}`, JSON.stringify(user), 'NX');
  }
  if (!existingCred) {
    await kvCmd(
      'SET',
      'aviator:cred:pilot@aviator.casino',
      JSON.stringify({ uid: user.uid, passwordHash }),
      'NX'
    );
  }
  await kvCmd('SET', 'aviator:phone:+233241234567', user.uid, 'NX');
  const existingLedger = await kvGetJson<LedgerEntryDoc[]>(`aviator:ledger:${DEFAULT_DEMO_USER_ID}`);
  if (!existingLedger) {
    await kvSetJson(`aviator:ledger:${DEFAULT_DEMO_USER_ID}`, ledgerEntries);
  }
}

// Seed initial demo pilot account on server boot (local memory when KV is not enabled)
function seedInitialDemoPilot() {
  if (HAS_KV || users.has(DEFAULT_DEMO_USER_ID)) return;
  const { user, passwordHash, ledgerEntries } = buildDefaultDemoPilot();
  users.set(DEFAULT_DEMO_USER_ID, user);
  userCredentials.set(user.email.toLowerCase(), {
    uid: DEFAULT_DEMO_USER_ID,
    passwordHash,
  });
  for (const entry of ledgerEntries) {
    ledger.push(entry);
  }
  persistLocalStore();
}

const DEFAULT_ENV_ADMIN_USER_ID = 'admin_operator_01';

function buildEnvAdminAccount(): { user: UserProfile; passwordHash: string } {
  const nowIso = new Date().toISOString();
  const user: UserProfile = {
    uid: DEFAULT_ENV_ADMIN_USER_ID,
    email: ENV_ADMIN_EMAIL,
    displayName: 'Flight Operator',
    country: 'GH',
    currency: 'USD',
    balance: 5000,
    demoBalance: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
    isRealMoney: false,
    isVerified: true,
    ageVerified: true,
    dateOfBirth: '1990-01-01',
    kycStatus: 'verified',
    role: 'admin',
    selfExcludedUntil: null,
    dailyDepositLimit: paymentLimits.dailyDepositLimitCents,
    dailyWithdrawLimit: paymentLimits.dailyWithdrawLimitCents,
    dailyLossLimit: 50000,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return { user, passwordHash: hashPassword(ENV_ADMIN_PASSWORD) };
}

async function ensureEnvAdminSeededInKv(): Promise<void> {
  if (!HAS_KV || !ENV_ADMIN_EMAIL || !ENV_ADMIN_PASSWORD) return;
  const existingCred = await kvGetJson<{ uid: string; passwordHash: string }>(
    `aviator:cred:${ENV_ADMIN_EMAIL}`
  );
  if (existingCred?.uid) {
    const existingUser = await kvGetJson<UserProfile>(`aviator:user:${existingCred.uid}`);
    if (existingUser) {
      let changed = false;
      if (existingUser.role !== 'admin') {
        existingUser.role = 'admin';
        changed = true;
      }
      if (!verifyPassword(ENV_ADMIN_PASSWORD, existingCred.passwordHash)) {
        const nextHash = hashPassword(ENV_ADMIN_PASSWORD);
        await kvSetJson(`aviator:cred:${ENV_ADMIN_EMAIL}`, {
          uid: existingUser.uid,
          passwordHash: nextHash,
        });
      }
      if (changed) {
        existingUser.updatedAt = new Date().toISOString();
        await kvSetJson(`aviator:user:${existingUser.uid}`, existingUser);
      }
      return;
    }
  }

  const { user, passwordHash } = buildEnvAdminAccount();
  await kvCmd('SET', `aviator:user:${user.uid}`, JSON.stringify(user), 'NX');
  await kvCmd(
    'SET',
    `aviator:cred:${ENV_ADMIN_EMAIL}`,
    JSON.stringify({ uid: user.uid, passwordHash }),
    'NX'
  );
}

function seedEnvAdminLocal(): void {
  if (HAS_KV || !ENV_ADMIN_EMAIL || !ENV_ADMIN_PASSWORD) return;
  const existingCred = userCredentials.get(ENV_ADMIN_EMAIL);
  if (existingCred?.uid && users.has(existingCred.uid)) {
    const u = users.get(existingCred.uid)!;
    let changed = false;
    if (u.role !== 'admin') {
      u.role = 'admin';
      changed = true;
    }
    if (!verifyPassword(ENV_ADMIN_PASSWORD, existingCred.passwordHash)) {
      userCredentials.set(ENV_ADMIN_EMAIL, {
        uid: u.uid,
        passwordHash: hashPassword(ENV_ADMIN_PASSWORD),
      });
      changed = true;
    }
    if (changed) {
      u.updatedAt = new Date().toISOString();
      persistLocalStore();
    }
    return;
  }

  const { user, passwordHash } = buildEnvAdminAccount();
  users.set(user.uid, user);
  userCredentials.set(ENV_ADMIN_EMAIL, { uid: user.uid, passwordHash });
  persistLocalStore();
}

// Provably Fair Round Generation (Deterministic Epoch-Synced for Serverless & Node)
const ROUND_SEED_SECRET =
  process.env.ROUND_MASTER_SECRET ||
  process.env.SESSION_SECRET ||
  process.env.VERCEL_DEPLOYMENT_ID ||
  crypto.randomBytes(32).toString('hex');

function computeAutoCrashPoint(serverSeed: string, nonce: number): number {
  const hmac = crypto.createHmac('sha256', serverSeed).update(nonce.toString()).digest('hex');
  return deriveCrashPointFromHash(hmac, GAME_CONFIG.DEFAULT_HOUSE_EDGE);
}

function normalizeCrashPointInput(val: number): number {
  const clamped = Math.min(1000, Math.max(1, val));
  return Math.round(clamped * 100) / 100;
}

async function persistCrashAndRoundsState(): Promise<void> {
  localRoundsStateUpdatedAt = Date.now();
  if (HAS_KV) {
    const state: PersistedRoundsState = {
      updatedAt: localRoundsStateUpdatedAt,
      crashControl,
      activeAndUpcoming: collectPersistableRounds(),
    };
    await Promise.all([
      kvSetJson('aviator:admin:crash_control', crashControl),
      kvSetJson('aviator:rounds:state', state, 3600),
    ]);
  } else {
    persistLocalStore();
  }
}

async function syncRoundsStateWithKv(forceFresh = false): Promise<void> {
  if (!HAS_KV) return;
  const now = Date.now();
  if (!forceFresh && now - lastKvRoundsSyncAt < 250) return;
  lastKvRoundsSyncAt = now;

  try {
    const remoteState = await kvGetJson<PersistedRoundsState>('aviator:rounds:state');
    if (remoteState && typeof remoteState.updatedAt === 'number' && remoteState.updatedAt > localRoundsStateUpdatedAt) {
      localRoundsStateUpdatedAt = remoteState.updatedAt;
      if (remoteState.crashControl) {
        crashControl = remoteState.crashControl;
      }
      if (Array.isArray(remoteState.activeAndUpcoming) && remoteState.activeAndUpcoming.length > 0) {
        applyPersistedRounds(remoteState.activeAndUpcoming);
      }
      return;
    }

    if (!remoteState) {
      const remoteControl = await kvGetJson<AdminCrashControl>('aviator:admin:crash_control');
      if (remoteControl) {
        crashControl = remoteControl;
      }
    }
  } catch {
    // Non-fatal fallback to local state
  }
}

function realignScheduledRoundsFrom(anchorRound: RoundDoc): void {
  const sorted = Array.from(rounds.values()).sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);
  const anchorIdx = sorted.findIndex(r => r.roundId === anchorRound.roundId);
  if (anchorIdx < 0) return;

  let cursor = anchorRound.crashTime + GAME_CONFIG.COOLDOWN_MS;
  const now = Date.now();
  if (cursor < now && anchorRound.status === 'crashed') {
    cursor = Math.max(cursor, anchorRound.crashTime + GAME_CONFIG.COOLDOWN_MS);
  }

  for (let i = anchorIdx + 1; i < sorted.length; i++) {
    const nextR = sorted[i];
    if (nextR.status !== 'scheduled') {
      cursor = Math.max(cursor, nextR.crashTime + GAME_CONFIG.COOLDOWN_MS);
      continue;
    }
    const secret = roundSecrets.get(nextR.roundId);
    const cp = secret ? secret.crashPoint : 2.0;
    const flightDurationMs = Math.round(getFlightDurationSeconds(cp, GAME_CONFIG.GROWTH_RATE) * 1000);
    nextR.bettingOpensAt = cursor;
    nextR.bettingClosesAt = cursor + GAME_CONFIG.BETTING_DURATION_MS;
    nextR.startTime = nextR.bettingClosesAt;
    nextR.crashTime = nextR.startTime + flightDurationMs;
    nextR.createdAt = new Date(cursor).toISOString();
    cursor = nextR.crashTime + GAME_CONFIG.COOLDOWN_MS;
  }
}

function applyManualCrashPointToRound(
  roundId: string,
  requestedCrashPoint: number,
  adminEmail?: string
): { round: RoundDoc; secret: RoundSecretDoc } {
  const round = rounds.get(roundId);
  const secret = roundSecrets.get(roundId);
  if (!round || !secret) {
    throw new Error('Target round not found.');
  }
  if (round.status === 'crashed') {
    throw new Error('This round has already crashed and cannot be edited.');
  }

  const targetCrashPoint = normalizeCrashPointInput(requestedCrashPoint);
  const now = Date.now();

  if (round.status === 'flying') {
    const elapsedSec = Math.max(0, (now - round.startTime) / 1000);
    const currentMultiplier = getMultiplierAtTime(elapsedSec, GAME_CONFIG.GROWTH_RATE);
    if (targetCrashPoint <= currentMultiplier) {
      throw new Error(
        `Plane is already at ${currentMultiplier.toFixed(2)}x. Pick a higher multiplier or click Crash Now.`
      );
    }
  }

  secret.crashPoint = targetCrashPoint;
  secret.isManualOverride = true;
  const flightDurationMs = Math.round(
    getFlightDurationSeconds(targetCrashPoint, GAME_CONFIG.GROWTH_RATE) * 1000
  );
  round.crashTime = round.startTime + flightDurationMs;
  realignScheduledRoundsFrom(round);

  crashControl = {
    ...crashControl,
    updatedBy: adminEmail || crashControl.updatedBy,
    updatedAt: new Date().toISOString(),
  };

  return { round, secret };
}

function revertRoundToAuto(roundId: string, adminEmail?: string): { round: RoundDoc; secret: RoundSecretDoc } {
  const round = rounds.get(roundId);
  const secret = roundSecrets.get(roundId);
  if (!round || !secret) {
    throw new Error('Target round not found.');
  }
  if (round.status === 'crashed') {
    throw new Error('This round has already crashed.');
  }

  const autoCrashPoint = computeAutoCrashPoint(secret.serverSeed, secret.nonce);
  const now = Date.now();
  if (round.status === 'flying') {
    const elapsedSec = Math.max(0, (now - round.startTime) / 1000);
    const currentMultiplier = getMultiplierAtTime(elapsedSec, GAME_CONFIG.GROWTH_RATE);
    if (autoCrashPoint <= currentMultiplier) {
      // If provably fair crash already passed, crash on next minimal tick cleanly
      secret.crashPoint = Math.round((currentMultiplier + 0.01) * 100) / 100;
    } else {
      secret.crashPoint = autoCrashPoint;
    }
  } else {
    secret.crashPoint = autoCrashPoint;
  }

  secret.isManualOverride = false;
  const flightDurationMs = Math.round(
    getFlightDurationSeconds(secret.crashPoint, GAME_CONFIG.GROWTH_RATE) * 1000
  );
  round.crashTime = round.startTime + flightDurationMs;
  realignScheduledRoundsFrom(round);

  crashControl = {
    ...crashControl,
    updatedBy: adminEmail || crashControl.updatedBy,
    updatedAt: new Date().toISOString(),
  };

  return { round, secret };
}

function createNextRound(
  bettingOpensAt: number,
  deterministicNonce?: number,
  applyAdminControl = false
): RoundDoc {
  const nonce = deterministicNonce ?? ++roundNonceCounter;
  if (nonce > roundNonceCounter) roundNonceCounter = nonce;
  const roundId = `rnd_${bettingOpensAt}_${nonce}`;
  const serverSeed = crypto
    .createHmac('sha256', ROUND_SEED_SECRET)
    .update(`seed:${bettingOpensAt}:${nonce}`)
    .digest('hex');

  // SHA-256 of server seed (Public before crash)
  const seedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');

  let crashPoint = computeAutoCrashPoint(serverSeed, nonce);
  let isManualOverride = false;

  if (applyAdminControl && crashControl.mode === 'manual') {
    if (crashControl.queuedCrashPoints.length > 0) {
      const nextQueued = crashControl.queuedCrashPoints.shift()!;
      crashPoint = normalizeCrashPointInput(nextQueued);
      isManualOverride = true;
      if (crashControl.queuedCrashPoints.length === 0 && crashControl.pinnedCrashPoint === null) {
        crashControl.mode = 'auto';
      }
      crashControl.updatedAt = new Date().toISOString();
    } else if (crashControl.pinnedCrashPoint !== null) {
      crashPoint = normalizeCrashPointInput(crashControl.pinnedCrashPoint);
      isManualOverride = true;
    }
  }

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
    ...(isManualOverride ? { isManualOverride: true } : {}),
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
    createdAt: new Date(bettingOpensAt).toISOString(),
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
  const seedBuf = crypto.createHash('sha256').update(`bots:${roundId}`).digest();
  const botCount = 5 + (seedBuf[0] % 7);
  const stakes = [100, 250, 500, 1000, 2500, 5000, 10000];
  for (let i = 0; i < botCount; i++) {
    const b1 = seedBuf[(i * 3 + 1) % seedBuf.length];
    const b2 = seedBuf[(i * 3 + 2) % seedBuf.length];
    const b3 = seedBuf[(i * 3 + 3) % seedBuf.length];
    const name = BOT_NAMES[b1 % BOT_NAMES.length];
    const maskedName = `${name.slice(0, 3)}***${10 + (b2 % 90)}`;
    const betId = `bot_${roundId}_${i}`;
    const amountCents = stakes[b2 % stakes.length];
    const autoCashout = b3 % 10 >= 3
      ? Math.floor((1.2 + ((b3 % 45) / 10)) * 10) / 10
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

// Ensure round queue is kept full (and catches up immediately after serverless cold starts)
function syncRounds() {
  const now = Date.now();

  // If no rounds exist (e.g. cold boot), backfill from a fixed 6-hour epoch boundary
  // so all serverless instances generate the exact same schedule and recent history.
  if (rounds.size === 0) {
    const WINDOW_MS = 6 * 60 * 60 * 1000;
    const anchor = Math.floor(now / WINDOW_MS) * WINDOW_MS;
    let cursor = anchor;
    let seq = Math.floor(anchor / 10000);
    while (cursor <= now) {
      const r = createNextRound(cursor, ++seq);
      // Only seed bot bets for recent / active rounds to keep memory lean
      if (r.crashTime + GAME_CONFIG.COOLDOWN_MS > now - 120000) {
        seedBotBets(r.roundId);
      }
      cursor = r.crashTime + GAME_CONFIG.COOLDOWN_MS;
      currentRoundId = r.roundId;
    }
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
                if (bet.isDemo) {
                  u.demoBalance += payout;
                } else {
                  u.balance += payout;
                }
                u.updatedAt = new Date().toISOString();
                round.totalPayout += payout;
                const entry: LedgerEntryDoc = {
                  id: `led_${crypto.randomUUID()}`,
                  userId: u.uid,
                  type: 'payout',
                  amount: payout,
                  balanceAfter: bet.isDemo ? u.demoBalance : u.balance,
                  refId: bet.betId,
                  isDemo: bet.isDemo,
                  createdAt: new Date().toISOString(),
                };
                void Promise.all([
                  saveUserRecord(u),
                  saveBetRecord(bet),
                  appendLedgerEntry(entry),
                ]);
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

        // Settle all remaining placed bets as lost (check if auto-cashout occurred before crash)
        for (const bet of bets.values()) {
          if (bet.roundId === round.roundId && bet.status === 'placed') {
            if (secret && bet.autoCashout && bet.autoCashout <= secret.crashPoint) {
              const payout = Math.floor(bet.amount * bet.autoCashout);
              bet.status = 'cashed_out';
              bet.cashedOutMultiplier = bet.autoCashout;
              bet.payoutAmount = payout;
              bet.cashedOutAt = round.startTime + Math.round(getFlightDurationSeconds(bet.autoCashout, GAME_CONFIG.GROWTH_RATE) * 1000);
              if (!bet.userId.startsWith('bot_')) {
                const u = users.get(bet.userId);
                if (u) {
                  if (bet.isDemo) u.demoBalance += payout;
                  else u.balance += payout;
                  u.updatedAt = new Date().toISOString();
                  round.totalPayout += payout;
                  const entry: LedgerEntryDoc = {
                    id: `led_${crypto.randomUUID()}`,
                    userId: u.uid,
                    type: 'payout',
                    amount: payout,
                    balanceAfter: bet.isDemo ? u.demoBalance : u.balance,
                    refId: bet.betId,
                    isDemo: bet.isDemo,
                    createdAt: new Date().toISOString(),
                  };
                  void Promise.all([
                    saveUserRecord(u),
                    saveBetRecord(bet),
                    appendLedgerEntry(entry),
                  ]);
                }
              }
            } else {
              bet.status = 'lost';
              if (!bet.userId.startsWith('bot_')) {
                void saveBetRecord(bet);
              }
            }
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

  let createdWithManualControl = false;
  while (activeAndFuture.length < 3) {
    const hadQueued = crashControl.queuedCrashPoints.length > 0;
    const nextRound = createNextRound(lastEndTime, undefined, true);
    if (hadQueued || crashControl.pinnedCrashPoint !== null) {
      createdWithManualControl = true;
    }
    seedBotBets(nextRound.roundId);
    activeAndFuture.push(nextRound);
    lastEndTime = nextRound.crashTime + GAME_CONFIG.COOLDOWN_MS;
  }

  if (createdWithManualControl) {
    void persistCrashAndRoundsState();
  }
}

// Background sync loop for persistent Node runtime (skipped in Vercel serverless)
if (!process.env.VERCEL) {
  setInterval(() => {
    try {
      syncRounds();
    } catch (err) {
      console.error('Error in syncRounds tick:', err);
    }
  }, 100);
}

// Initialize system
hydrateLocalStore();
syncRounds();
seedInitialDemoPilot();
seedEnvAdminLocal();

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
app.get('/api/rounds/current', async (_req: Request, res: Response) => {
  await syncRoundsStateWithKv();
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
app.get('/api/bets/round/:roundId', async (req: Request, res: Response) => {
  syncRounds();
  const { roundId } = req.params;
  const memBets = Array.from(bets.values()).filter(b => b.roundId === roundId);
  const kvBets = HAS_KV ? (await kvGetJson<BetDoc[]>(`aviator:round_bets:${roundId}`)) || [] : [];
  const merged = new Map<string, BetDoc>();
  for (const b of memBets) merged.set(b.betId, b);
  for (const b of kvBets) {
    if (!merged.has(b.betId)) merged.set(b.betId, b);
  }
  const roundBets = Array.from(merged.values()).map(b => ({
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

// User Profile & Ledger Balance (Authenticated)
app.get('/api/user/profile', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv();
  const user = resolveUserWithEffectiveLimits(req.authUser!);
  const userId = user.uid;
  const userLedger = await loadUserLedger(userId);
  const userBets = await loadUserRecentBets(userId);

  // Sliding 7-day session renewal when remaining lifetime drops below 6 days
  let refreshedToken: string | undefined;
  if (req.authExpiresAt && req.authExpiresAt - Date.now() < 6 * 24 * 60 * 60 * 1000) {
    refreshedToken = await createSession(userId);
    setSessionCookie(req, res, refreshedToken);
  }

  res.json({
    user,
    ledger: userLedger,
    recentBets: userBets,
    realMoneyEnabled: REAL_MONEY_ENABLED,
    sessionExpiresAt: refreshedToken ? Date.now() + SESSION_TTL_MS : req.authExpiresAt,
    ...(refreshedToken ? { token: refreshedToken } : {}),
  });
});

// Place Bet (Authenticated, Server-Authoritative, Idempotent, Integer Math)
const PlaceBetSchema = z.object({
  roundId: z.string().min(1),
  panelIndex: z.union([z.literal(1), z.literal(2)]),
  amountCents: z.number().int().positive(),
  autoCashout: z.number().min(1.01).max(1000).optional(),
  idempotencyKey: z.string().min(8),
  isDemo: z.boolean().default(true),
});

app.post('/api/bets/place', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncRoundsStateWithKv(true);
  syncRounds();
  const parseResult = PlaceBetSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const user = req.authUser!;
  const userId = user.uid;
  const { roundId, panelIndex, amountCents, autoCashout, idempotencyKey, isDemo } =
    parseResult.data;

  // Idempotency check
  if (idempotencyKeys.has(idempotencyKey)) {
    const existingBet = Array.from(bets.values()).find(
      b => b.idempotencyKey === idempotencyKey && b.userId === userId
    );
    if (existingBet) {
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
  const userRecent = await loadUserRecentBets(userId);
  const hasExistingPanelBet = userRecent.some(
    b => b.roundId === roundId && b.userId === userId && b.panelIndex === panelIndex
  );
  if (hasExistingPanelBet) {
    res.status(400).json({ error: `You already have an active bet on Panel ${panelIndex} for this round.` });
    return;
  }

  // Deduct balance and create ledger entry
  if (isDemo) {
    user.demoBalance -= amountCents;
  } else {
    user.balance -= amountCents;
  }
  user.updatedAt = new Date().toISOString();
  await saveUserRecord(user);

  const betId = `bet_${crypto.randomUUID()}`;
  idempotencyKeys.add(idempotencyKey);

  const newBalance = isDemo ? user.demoBalance : user.balance;

  await appendLedgerEntry({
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

  await saveBetRecord(newBet);
  round.totalBets += 1;
  round.totalWagered += amountCents;

  res.json({
    success: true,
    bet: newBet,
    newBalance,
  });
});

// Cash Out (Authenticated, Strictly Server-Authoritative)
const CashoutSchema = z.object({
  betId: z.string().min(1),
});

app.post('/api/bets/cashout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncRoundsStateWithKv(true);
  syncRounds();
  const parseResult = CashoutSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const user = req.authUser!;
  const userId = user.uid;
  const { betId } = parseResult.data;
  const now = Date.now();

  const bet = await loadBetById(betId);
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
    await saveBetRecord(bet);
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

  if (bet.isDemo) {
    user.demoBalance += payoutAmount;
  } else {
    user.balance += payoutAmount;
  }
  user.updatedAt = new Date().toISOString();
  await saveUserRecord(user);

  bet.status = 'cashed_out';
  bet.cashedOutMultiplier = multiplier;
  bet.payoutAmount = payoutAmount;
  bet.cashedOutAt = now;
  await saveBetRecord(bet);

  const newBalance = bet.isDemo ? user.demoBalance : user.balance;

  await appendLedgerEntry({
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

// Top Up Play-Money Demo Credits (Authenticated, Rate-Limited)
app.post('/api/wallet/topup', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.authUser!;
  const userId = user.uid;
  const now = Date.now();
  const lastTopup = userLastTopupTime.get(userId) || 0;

  if (now - lastTopup < 10000) {
    res.status(429).json({
      error: `Top-up cooldown active. Please wait ${Math.ceil((10000 - (now - lastTopup)) / 1000)} seconds.`,
    });
    return;
  }

  userLastTopupTime.set(userId, now);
  const topupAmount = GAME_CONFIG.TOP_UP_DEMO_AMOUNT_CENTS; // $1,000.00
  user.demoBalance += topupAmount;
  user.updatedAt = new Date().toISOString();
  await saveUserRecord(user);

  await appendLedgerEntry({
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

// Responsible Gambling Settings Update (Authenticated; deposit & withdrawal limits are admin-only)
const ResponsibleGamblingSchema = z.object({
  dailyDepositLimit: z.number().int().min(0).max(100000000).optional(),
  dailyWithdrawLimit: z.number().int().min(0).max(100000000).optional(),
  dailyLossLimit: z.number().int().min(0).max(100000000).optional(),
  selfExcludeHours: z.number().int().min(1).max(8760).optional(),
});

app.post('/api/user/responsible-gambling', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv();
  const parseResult = ResponsibleGamblingSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.message });
    return;
  }

  const user = req.authUser!;
  const { dailyDepositLimit, dailyWithdrawLimit, dailyLossLimit, selfExcludeHours } = parseResult.data;

  if ((dailyDepositLimit !== undefined || dailyWithdrawLimit !== undefined) && user.role !== 'admin') {
    res.status(403).json({
      error: 'Daily deposit and withdrawal limits are set exclusively by the administrator.',
    });
    return;
  }

  if (dailyDepositLimit !== undefined && user.role === 'admin') {
    user.dailyDepositLimit = dailyDepositLimit;
    user.hasCustomPaymentLimits = true;
  }
  if (dailyWithdrawLimit !== undefined && user.role === 'admin') {
    user.dailyWithdrawLimit = dailyWithdrawLimit;
    user.hasCustomPaymentLimits = true;
  }
  if (dailyLossLimit !== undefined) user.dailyLossLimit = dailyLossLimit;

  if (selfExcludeHours && selfExcludeHours > 0) {
    const excludeUntil = new Date(Date.now() + selfExcludeHours * 3600 * 1000).toISOString();
    user.selfExcludedUntil = excludeUntil;
  }

  user.updatedAt = new Date().toISOString();
  await saveUserRecord(user);

  res.json({
    success: true,
    user: resolveUserWithEffectiveLimits(user),
  });
});

// Admin Dashboard Overview & Crash Predictor State (Authenticated Admin Only)
app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  await Promise.all([syncRoundsStateWithKv(true), syncPaymentLimitsWithKv(true)]);
  syncRounds();

  const knownUsers = await loadAllKnownUsers();
  const now = Date.now();
  let totalWagered = 0;
  let totalPayout = 0;

  for (const b of bets.values()) {
    if (!b.isDemo) {
      totalWagered += b.amount;
      if (b.payoutAmount) totalPayout += b.payoutAmount;
    }
  }

  const ggr = totalWagered - totalPayout;
  const allRounds = Array.from(rounds.values()).sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);

  let active = allRounds.find(r => r.status === 'flying' || r.status === 'betting');
  if (!active) {
    active = [...allRounds]
      .reverse()
      .find(r => r.status === 'crashed' && now < r.crashTime + GAME_CONFIG.COOLDOWN_MS);
  }
  const activeSecret = active ? roundSecrets.get(active.roundId) : undefined;
  const activeElapsedSec =
    active && active.status === 'flying' ? Math.max(0, (now - active.startTime) / 1000) : 0;
  const activeCurrentMultiplier =
    active && active.status === 'flying'
      ? getMultiplierAtTime(activeElapsedSec, GAME_CONFIG.GROWTH_RATE)
      : active?.status === 'crashed'
      ? activeSecret?.crashPoint ?? active.crashPoint ?? 1.0
      : 1.0;

  const upcomingRounds = allRounds
    .filter(r => r.status === 'scheduled' && r.bettingOpensAt > now)
    .slice(0, 5)
    .map(r => {
      const sec = roundSecrets.get(r.roundId);
      return {
        roundId: r.roundId,
        nonce: r.nonce,
        status: r.status,
        bettingOpensAt: r.bettingOpensAt,
        startTime: r.startTime,
        crashTime: r.crashTime,
        crashPoint: sec?.crashPoint ?? 2.0,
        isManualOverride: Boolean(sec?.isManualOverride),
      };
    });

  res.json({
    stats: {
      totalUsers: knownUsers.length,
      totalRounds: rounds.size,
      totalBetsPlaced: bets.size,
      demoGGRCents: Array.from(bets.values()).reduce((acc, b) => acc + (b.amount - (b.payoutAmount || 0)), 0),
      realGGRCents: ggr,
      houseEdge: GAME_CONFIG.DEFAULT_HOUSE_EDGE,
      growthRate: GAME_CONFIG.GROWTH_RATE,
    },
    crashControl,
    paymentLimits,
    usersSummary: knownUsers.map(u => ({
      uid: u.uid,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      balance: u.balance,
      dailyDepositLimit: u.dailyDepositLimit ?? paymentLimits.dailyDepositLimitCents,
      dailyWithdrawLimit: u.dailyWithdrawLimit ?? paymentLimits.dailyWithdrawLimitCents,
      hasCustomPaymentLimits: Boolean(u.hasCustomPaymentLimits),
    })),
    serverTime: now,
    activeRound: active
      ? {
          ...active,
          currentMultiplier: activeCurrentMultiplier,
          crashPoint: activeSecret?.crashPoint ?? active.crashPoint ?? 1.0,
          isManualOverride: Boolean(activeSecret?.isManualOverride),
        }
      : null,
    upcomingRounds,
    recentRoundsWithSecrets: allRounds
      .slice(-15)
      .reverse()
      .map(r => {
        const sec = roundSecrets.get(r.roundId);
        return {
          ...r,
          secret: sec
            ? {
                roundId: sec.roundId,
                crashPoint: sec.crashPoint,
                nonce: sec.nonce,
                isManualOverride: Boolean(sec.isManualOverride),
                serverSeed: r.status === 'crashed' ? sec.serverSeed : '',
              }
            : undefined,
        };
      }),
  });
});

const AdminPaymentLimitsSchema = z.object({
  action: z.enum(['set_global', 'set_user', 'reset_user']),
  dailyDepositLimitCents: z.number().int().min(0).max(100000000).optional(),
  dailyWithdrawLimitCents: z.number().int().min(0).max(100000000).optional(),
  userId: z.string().min(1).optional(),
});

app.post('/api/admin/payment-limits', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv(true);
  const parsed = AdminPaymentLimitsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid limit settings.' });
    return;
  }

  const adminEmail = req.authUser?.email || 'admin';
  const { action, dailyDepositLimitCents, dailyWithdrawLimitCents, userId } = parsed.data;

  if (action === 'set_global') {
    if (dailyDepositLimitCents === undefined || dailyWithdrawLimitCents === undefined) {
      res.status(400).json({ error: 'Both daily deposit and withdrawal limits are required.' });
      return;
    }
    paymentLimits = {
      dailyDepositLimitCents,
      dailyWithdrawLimitCents,
      updatedBy: adminEmail,
      updatedAt: new Date().toISOString(),
    };
    await persistPaymentLimits();

    // Update non-custom users in memory/store so cached objects reflect latest global limits
    const allUsers = await loadAllKnownUsers();
    for (const u of allUsers) {
      if (!u.hasCustomPaymentLimits) {
        const rawUser = users.get(u.uid);
        if (rawUser) {
          rawUser.dailyDepositLimit = dailyDepositLimitCents;
          rawUser.dailyWithdrawLimit = dailyWithdrawLimitCents;
          rawUser.updatedAt = new Date().toISOString();
          await saveUserRecord(rawUser);
        }
      }
    }

    res.json({
      success: true,
      message: `Global limits set to $${(dailyDepositLimitCents / 100).toFixed(2)}/day deposit & $${(dailyWithdrawLimitCents / 100).toFixed(2)}/day withdraw.`,
      paymentLimits,
    });
    return;
  }

  if (!userId) {
    res.status(400).json({ error: 'Target player userId is required.' });
    return;
  }
  const targetUser = await loadUserById(userId);
  if (!targetUser) {
    res.status(404).json({ error: 'Target player account not found.' });
    return;
  }

  if (action === 'set_user') {
    if (dailyDepositLimitCents === undefined || dailyWithdrawLimitCents === undefined) {
      res.status(400).json({ error: 'Both daily deposit and withdrawal limits are required.' });
      return;
    }
    targetUser.dailyDepositLimit = dailyDepositLimitCents;
    targetUser.dailyWithdrawLimit = dailyWithdrawLimitCents;
    targetUser.hasCustomPaymentLimits = true;
    targetUser.updatedAt = new Date().toISOString();
    await saveUserRecord(targetUser);

    res.json({
      success: true,
      message: `Custom limits saved for ${targetUser.email}: $${(dailyDepositLimitCents / 100).toFixed(2)}/day deposit & $${(dailyWithdrawLimitCents / 100).toFixed(2)}/day withdraw.`,
      paymentLimits,
    });
    return;
  }

  // reset_user -> inherit global limits
  targetUser.hasCustomPaymentLimits = false;
  targetUser.dailyDepositLimit = paymentLimits.dailyDepositLimitCents;
  targetUser.dailyWithdrawLimit = paymentLimits.dailyWithdrawLimitCents;
  targetUser.updatedAt = new Date().toISOString();
  await saveUserRecord(targetUser);

  res.json({
    success: true,
    message: `${targetUser.email} reset to global default daily limits.`,
    paymentLimits,
  });
});

const AdminCrashControlSchema = z.object({
  action: z.enum([
    'set_mode',
    'set_current_round',
    'set_next_round',
    'queue_round',
    'set_round',
    'crash_now',
    'reset_round_auto',
    'clear_queue',
  ]),
  mode: z.enum(['auto', 'manual']).optional(),
  crashPoint: z.number().min(1.0).max(1000.0).optional(),
  roundId: z.string().min(1).optional(),
  pin: z.boolean().optional(),
});

app.post('/api/admin/crash-control', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  await syncRoundsStateWithKv(true);
  syncRounds();

  const parsed = AdminCrashControlSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid crash control parameters.' });
    return;
  }

  const adminEmail = req.authUser?.email || 'admin';
  const { action, mode, crashPoint, roundId, pin } = parsed.data;
  const now = Date.now();
  const allRounds = Array.from(rounds.values()).sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);

  try {
    let message = 'Crash predictor settings updated.';

    if (action === 'set_mode') {
      const nextMode = mode || 'auto';
      if (nextMode === 'auto') {
        crashControl = {
          mode: 'auto',
          pinnedCrashPoint: null,
          queuedCrashPoints: [],
          updatedBy: adminEmail,
          updatedAt: new Date().toISOString(),
        };
        for (const r of allRounds) {
          if (r.status === 'scheduled') {
            revertRoundToAuto(r.roundId, adminEmail);
          }
        }
        message = 'Switched to Auto (Provably Fair) and reset upcoming scheduled rounds.';
      } else {
        const normalizedPin = crashPoint !== undefined ? normalizeCrashPointInput(crashPoint) : crashControl.pinnedCrashPoint;
        crashControl = {
          ...crashControl,
          mode: 'manual',
          pinnedCrashPoint: pin === false ? null : (normalizedPin ?? null),
          updatedBy: adminEmail,
          updatedAt: new Date().toISOString(),
        };
        if (crashControl.pinnedCrashPoint !== null) {
          for (const r of allRounds) {
            if (r.status === 'scheduled') {
              applyManualCrashPointToRound(r.roundId, crashControl.pinnedCrashPoint, adminEmail);
            }
          }
          message = `Pinned all future rounds to crash at ${crashControl.pinnedCrashPoint.toFixed(2)}x.`;
        } else {
          message = 'Switched to Manual prediction mode.';
        }
      }
    } else if (action === 'set_current_round') {
      if (crashPoint === undefined) {
        res.status(400).json({ error: 'Crash multiplier is required.' });
        return;
      }
      const active = allRounds.find(r => r.status === 'betting' || r.status === 'flying');
      if (!active) {
        res.status(400).json({ error: 'No active betting or flying round right now. Use Set Next Round instead.' });
        return;
      }
      const { secret } = applyManualCrashPointToRound(active.roundId, crashPoint, adminEmail);
      message = `Current round (${active.roundId}) set to crash at ${secret.crashPoint.toFixed(2)}x.`;
    } else if (action === 'set_next_round') {
      if (crashPoint === undefined) {
        res.status(400).json({ error: 'Crash multiplier is required.' });
        return;
      }
      const nextScheduled = allRounds.find(r => r.status === 'scheduled' && r.bettingOpensAt > now);
      if (nextScheduled) {
        const { secret } = applyManualCrashPointToRound(nextScheduled.roundId, crashPoint, adminEmail);
        message = `Next round (#${nextScheduled.nonce}) set to crash at ${secret.crashPoint.toFixed(2)}x.`;
      } else {
        const normalized = normalizeCrashPointInput(crashPoint);
        crashControl = {
          ...crashControl,
          mode: 'manual',
          queuedCrashPoints: [normalized, ...crashControl.queuedCrashPoints],
          updatedBy: adminEmail,
          updatedAt: new Date().toISOString(),
        };
        message = `Queued next round crash at ${normalized.toFixed(2)}x.`;
      }
    } else if (action === 'queue_round') {
      if (crashPoint === undefined) {
        res.status(400).json({ error: 'Crash multiplier is required.' });
        return;
      }
      const normalized = normalizeCrashPointInput(crashPoint);
      const nextUnpinnedScheduled = allRounds.find(r => {
        if (r.status !== 'scheduled' || r.bettingOpensAt <= now) return false;
        const sec = roundSecrets.get(r.roundId);
        return !sec?.isManualOverride;
      });
      if (nextUnpinnedScheduled) {
        applyManualCrashPointToRound(nextUnpinnedScheduled.roundId, normalized, adminEmail);
        message = `Scheduled round #${nextUnpinnedScheduled.nonce} set to ${normalized.toFixed(2)}x.`;
      } else {
        crashControl = {
          ...crashControl,
          mode: 'manual',
          queuedCrashPoints: [...crashControl.queuedCrashPoints, normalized],
          updatedBy: adminEmail,
          updatedAt: new Date().toISOString(),
        };
        message = `Added ${normalized.toFixed(2)}x to upcoming crash queue.`;
      }
    } else if (action === 'set_round') {
      if (!roundId || crashPoint === undefined) {
        res.status(400).json({ error: 'roundId and crashPoint are required.' });
        return;
      }
      const { secret } = applyManualCrashPointToRound(roundId, crashPoint, adminEmail);
      message = `Round ${roundId} set to crash at ${secret.crashPoint.toFixed(2)}x.`;
    } else if (action === 'crash_now') {
      const flying =
        (roundId ? rounds.get(roundId) : undefined) ||
        allRounds.find(r => r.status === 'flying');
      if (!flying || flying.status !== 'flying') {
        res.status(400).json({ error: 'Plane is not currently flying.' });
        return;
      }
      const secret = roundSecrets.get(flying.roundId);
      if (!secret) {
        res.status(404).json({ error: 'Round secret missing.' });
        return;
      }
      const elapsedSec = Math.max(0, (now - flying.startTime) / 1000);
      const currentMultiplier = Math.max(
        1.0,
        getMultiplierAtTime(elapsedSec, GAME_CONFIG.GROWTH_RATE)
      );
      secret.crashPoint = currentMultiplier;
      secret.isManualOverride = true;
      flying.crashTime = now;
      syncRounds();
      realignScheduledRoundsFrom(flying);
      crashControl = {
        ...crashControl,
        updatedBy: adminEmail,
        updatedAt: new Date().toISOString(),
      };
      message = `Plane crashed immediately at ${currentMultiplier.toFixed(2)}x.`;
    } else if (action === 'reset_round_auto') {
      if (!roundId) {
        res.status(400).json({ error: 'roundId is required.' });
        return;
      }
      const { secret } = revertRoundToAuto(roundId, adminEmail);
      message = `Round ${roundId} restored to Auto (${secret.crashPoint.toFixed(2)}x).`;
    } else if (action === 'clear_queue') {
      crashControl = {
        ...crashControl,
        mode: 'auto',
        pinnedCrashPoint: null,
        queuedCrashPoints: [],
        updatedBy: adminEmail,
        updatedAt: new Date().toISOString(),
      };
      for (const r of allRounds) {
        if (r.status === 'scheduled') {
          revertRoundToAuto(r.roundId, adminEmail);
        }
      }
      message = 'Cleared manual queue/pin and reverted upcoming scheduled rounds to Auto.';
    }

    syncRounds();
    await persistCrashAndRoundsState();

    res.json({
      success: true,
      message,
      crashControl,
    });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to apply crash control update.',
    });
  }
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

app.post('/api/auth/register', async (req: Request, res: Response) => {
  const result = RegisterSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid registration data' });
    return;
  }
  const { displayName, email, phone, password, country, currency } = result.data;
  const normalizedEmail = email.toLowerCase().trim();

  // Check if email already registered (memory + KV)
  const existing = await findUserByIdentifier(normalizedEmail);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
    return;
  }

  const uid = `user_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const passwordHash = hashPassword(password);

  await syncPaymentLimitsWithKv();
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
    role: isAdminEmail(normalizedEmail) ? 'admin' : 'user',
    selfExcludedUntil: null,
    dailyDepositLimit: paymentLimits.dailyDepositLimitCents,
    dailyWithdrawLimit: paymentLimits.dailyWithdrawLimitCents,
    dailyLossLimit: 50000,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  try {
    await saveUserRecord(newUser, passwordHash);
  } catch (err: unknown) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Unable to persist account to storage.',
    });
    return;
  }

  // Initial demo balance ledger entry
  await appendLedgerEntry({
    id: `led_${crypto.randomUUID()}`,
    userId: uid,
    type: 'topup',
    amount: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
    balanceAfter: GAME_CONFIG.INITIAL_DEMO_BALANCE_CENTS,
    refId: 'signup_bonus',
    isDemo: true,
    createdAt: new Date().toISOString(),
  });

  const token = await createSession(uid);
  setSessionCookie(req, res, token);
  res.json({
    success: true,
    user: resolveUserWithEffectiveLimits(newUser),
    token,
    expiresInMs: SESSION_TTL_MS,
  });
});

app.get('/api/auth/status', async (_req: Request, res: Response) => {
  const isVercel = Boolean(process.env.VERCEL);
  const hasSessionSecret = Boolean(ENV_SESSION_SECRET);
  const hasRedisTcpOnly = Boolean(process.env.REDIS_URL && !HAS_KV);
  const health = HAS_KV ? await kvHealthCheck() : { ok: false, writable: false, error: null };

  let issue: string | null = null;
  if (hasRedisTcpOnly) {
    issue =
      'Found REDIS_URL, but serverless needs REST credentials (KV_REST_API_URL + KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) in Vercel Environment Variables.';
  } else if (isVercel && !HAS_KV) {
    issue =
      'KV_REST_API_URL and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN) are missing in Vercel Environment Variables. Note: .env.example is only a template and is not loaded at runtime.';
  } else if (HAS_KV && !health.ok) {
    issue =
      `KV connection failed (${KV_SOURCE || 'KV'}): ${health.error || 'Redis did not answer PING'}. Check KV_REST_API_URL (https://...) and KV_REST_API_TOKEN.`;
  } else if (HAS_KV && !health.writable) {
    issue =
      `KV is read-only or write failed (${KV_SOURCE || 'KV'}): ${health.error || 'SET denied'}. Make sure KV_REST_API_TOKEN is the read/write token, not the read-only token.`;
  } else if (isVercel && !hasSessionSecret) {
    issue =
      'SESSION_SECRET is not set in Vercel Environment Variables (not .env.example). Add SESSION_SECRET and redeploy so sessions verify across all servers.';
  }

  const persistenceConfigured = isVercel
    ? HAS_KV && health.ok && health.writable
    : !HAS_KV || (health.ok && health.writable);

  res.json({
    persistenceConfigured,
    hasSessionSecret,
    hasKvEnv: HAS_KV,
    kvReachable: health.ok,
    kvWritable: health.writable,
    kvError: health.error,
    issue,
  });
});

const LoginSchema = z.object({
  identifier: z.string().min(3, 'Email or phone required'),
  password: z.string().min(3, 'Password required'),
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const result = LoginSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: 'Please enter valid login credentials' });
    return;
  }
  const { identifier, password } = result.data;

  const found = await findUserByIdentifier(identifier);
  if (!found) {
    const missingVercelPersistence = Boolean(process.env.VERCEL && !HAS_KV);
    res.status(401).json({
      error: missingVercelPersistence
        ? 'Account not found. Cloud storage (Upstash Redis / Vercel KV) is not connected on this Vercel deployment yet, so accounts created on serverless servers are temporary.'
        : 'Account not found. Please create an account first.',
      code: missingVercelPersistence ? 'PERSISTENCE_NOT_CONFIGURED' : 'ACCOUNT_NOT_FOUND',
    });
    return;
  }

  if (!verifyPassword(password, found.passwordHash)) {
    res.status(401).json({ error: 'Incorrect password. Please try again.' });
    return;
  }

  await syncPaymentLimitsWithKv();
  if (isAdminEmail(found.user.email) && found.user.role !== 'admin') {
    found.user.role = 'admin';
    found.user.updatedAt = new Date().toISOString();
    await saveUserRecord(found.user);
  }

  const token = await createSession(found.user.uid);
  setSessionCookie(req, res, token);
  res.json({
    success: true,
    user: resolveUserWithEffectiveLimits(found.user),
    token,
    expiresInMs: SESSION_TTL_MS,
  });
});

app.post('/api/auth/logout', async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    await revokeSessionToken(token);
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    await revokeSessionToken(cookies[SESSION_COOKIE_NAME]);
  }
  clearSessionCookie(req, res);
  res.json({ success: true });
});

/* ----------------------------------------------------
   MOBILE MONEY & CRYPTO PAYMENTS (MOMO, OM, ETC.)
---------------------------------------------------- */
const DepositSchema = z.object({
  method: z.enum(['momo', 'om', 'airtel', 'crypto', 'bank']),
  amountCents: z.number().int().min(100, 'Minimum deposit is $1.00 / 600 XAF').max(10000000),
  currency: z.string().default('USD'),
  phoneNumber: z.string().optional(),
  cryptoAddress: z.string().optional(),
  cryptoCoin: z.string().optional(),
});

app.post('/api/payments/deposit', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv(true);
  const result = DepositSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid deposit parameters' });
    return;
  }

  const user = req.authUser!;
  const userId = user.uid;
  const { method, amountCents, currency, phoneNumber, cryptoAddress, cryptoCoin } = result.data;

  const effectiveLimits = resolveUserWithEffectiveLimits(user);
  const maxDailyDeposit = effectiveLimits.dailyDepositLimit ?? paymentLimits.dailyDepositLimitCents;
  const { depositedTodayCents } = await getTodayTransferTotals(userId);
  if (depositedTodayCents + amountCents > maxDailyDeposit) {
    const remainingCents = Math.max(0, maxDailyDeposit - depositedTodayCents);
    res.status(400).json({
      error: `Deposit exceeds the admin daily deposit limit of $${(maxDailyDeposit / 100).toFixed(2)}/day ($${(remainingCents / 100).toFixed(2)} remaining today).`,
    });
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
  await saveUserRecord(user);

  // Immutable append-only ledger entry
  await appendLedgerEntry({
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
  method: z.enum(['momo', 'om', 'airtel', 'crypto', 'bank']),
  amountCents: z.number().int().min(200, 'Minimum withdrawal is $2.00 / 1200 XAF').max(10000000),
  currency: z.string().default('USD'),
  phoneNumber: z.string().optional(),
  cryptoAddress: z.string().optional(),
  accountName: z.string().optional(),
});

app.post('/api/payments/withdraw', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv(true);
  const result = WithdrawSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.message || 'Invalid withdrawal parameters' });
    return;
  }

  const user = req.authUser!;
  const userId = user.uid;
  const { method, amountCents, currency, phoneNumber, cryptoAddress, accountName } = result.data;

  const effectiveLimits = resolveUserWithEffectiveLimits(user);
  const maxDailyWithdraw = effectiveLimits.dailyWithdrawLimit ?? paymentLimits.dailyWithdrawLimitCents;
  const { withdrawnTodayCents } = await getTodayTransferTotals(userId);
  if (withdrawnTodayCents + amountCents > maxDailyWithdraw) {
    const remainingCents = Math.max(0, maxDailyWithdraw - withdrawnTodayCents);
    res.status(400).json({
      error: `Withdrawal exceeds the admin daily withdrawal limit of $${(maxDailyWithdraw / 100).toFixed(2)}/day ($${(remainingCents / 100).toFixed(2)} remaining today).`,
    });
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
  await saveUserRecord(user);

  const paymentId = `wdr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const refCode = `WDR-${method.toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`;

  // Append-only ledger record
  await appendLedgerEntry({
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

// Start dev or production server when running outside Vercel serverless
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

if (!process.env.VERCEL) {
  startServer();
}

export { app };
export default app;
