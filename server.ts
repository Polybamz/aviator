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
import {
  SUPPORTED_CURRENCIES,
  convertMinor,
  currencyConfig,
  formatMoney,
  normalizeCurrency,
  type CurrencyCode,
} from './src/lib/currency.ts';
import type {
  AdminCrashControl,
  AdminPaymentLimits,
  BetDoc,
  CollectionAccount,
  DepositRequest,
  LedgerEntryDoc,
  ManualDepositMethod,
  RoundDoc,
  RoundSecretDoc,
  UserProfile,
  WithdrawalRequest,
  WithdrawalSettings,
} from './src/types/game.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

// Live game data must never be served from a CDN or browser cache (Vercel edge, proxies)
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  next();
});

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

// Zod 4's error.message is a JSON dump of every issue; surface the first human-readable one.
function zodErrorMessage(error: z.ZodError, fallback = 'Invalid request data.'): string {
  const issue = error.issues[0];
  if (!issue) return fallback;
  const field = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  return issue.message ? `${field}${issue.message}` : fallback;
}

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

// Player sessions and admin sessions are separate: different cookies, different lifetimes,
// and the scope is signed into the token so a player token can never reach admin APIs.
type SessionScope = 'player' | 'admin';

interface SessionRecord {
  uid: string;
  expiresAt: number;
  scope: SessionScope;
}

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const SESSION_COOKIE_NAME = 'aviator_session';
const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours
const ADMIN_SESSION_TTL_MS = ADMIN_SESSION_TTL_SECONDS * 1000;
const ADMIN_SESSION_COOKIE_NAME = 'aviator_admin_session';
const ADMIN_COOKIE_PATH = '/api/admin'; // admin cookie is only ever sent to admin APIs

const COOKIE_CONFIG: Record<SessionScope, { name: string; path: string; maxAge: number }> = {
  player: { name: SESSION_COOKIE_NAME, path: '/', maxAge: SESSION_TTL_SECONDS },
  admin: { name: ADMIN_SESSION_COOKIE_NAME, path: ADMIN_COOKIE_PATH, maxAge: ADMIN_SESSION_TTL_SECONDS },
};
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
  stats?: PlatformStats;
  deposits?: DepositRequest[];
  collectionAccounts?: CollectionAccount[];
  withdrawals?: WithdrawalRequest[];
  withdrawalSettings?: WithdrawalSettings;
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

function setSessionCookie(req: Request, res: Response, token: string, scope: SessionScope = 'player'): void {
  const cfg = COOKIE_CONFIG[scope];
  const attrs = [
    `${cfg.name}=${encodeURIComponent(token)}`,
    `Path=${cfg.path}`,
    `Max-Age=${cfg.maxAge}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response, scope: SessionScope = 'player'): void {
  const cfg = COOKIE_CONFIG[scope];
  const attrs = [
    `${cfg.name}=`,
    `Path=${cfg.path}`,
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

async function signSessionToken(uid: string, expiresAt: number, scope: SessionScope): Promise<string> {
  const secret = await getSessionSecret();
  const payload = Buffer.from(JSON.stringify({ uid, exp: expiresAt, scope }), 'utf8').toString('base64url');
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
    // Tokens issued before scopes existed carry no scope and are treated as player tokens
    const scope: SessionScope = parsed.scope === 'admin' ? 'admin' : 'player';
    return { uid: parsed.uid, expiresAt: parsed.exp, scope };
  } catch {
    return null;
  }
}

async function createSession(uid: string, scope: SessionScope = 'player'): Promise<string> {
  const expiresAt = Date.now() + (scope === 'admin' ? ADMIN_SESSION_TTL_MS : SESSION_TTL_MS);
  const token = await signSessionToken(uid, expiresAt, scope);
  sessions.set(token, { uid, expiresAt, scope });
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

/* ---------- Manual mobile-money deposits ----------
   The player sends money to the operator's number, enters the transaction ID, and is credited
   at once (playable, not withdrawable). An admin then approves, corrects or rejects it; the
   balance moves by (approved - claimed), never below zero. */
const depositRequests = new Map<string, DepositRequest>();
let collectionAccounts: CollectionAccount[] = [];
let collectionAccountsSyncedAt = 0;
const MANUAL_DEPOSIT_METHODS: ManualDepositMethod[] = ['momo', 'om'];
const DEPOSIT_METHOD_LABEL: Record<ManualDepositMethod, string> = { momo: 'MTN MoMo', om: 'Orange Money' };

function sanitizeCollectionAccounts(list: unknown): CollectionAccount[] {
  if (!Array.isArray(list)) return [];
  const out: CollectionAccount[] = [];
  for (const method of MANUAL_DEPOSIT_METHODS) {
    const a = list.find(x => x && typeof x === 'object' && (x as CollectionAccount).method === method) as
      | CollectionAccount
      | undefined;
    if (!a) continue;
    out.push({
      method,
      number: String(a.number || '').trim().slice(0, 30),
      accountName: String(a.accountName || '').trim().slice(0, 60),
      enabled: Boolean(a.enabled),
    });
  }
  return out;
}

async function syncCollectionAccounts(forceFresh = false): Promise<void> {
  if (!HAS_KV) return;
  if (!forceFresh && Date.now() - collectionAccountsSyncedAt < 3000) return;
  collectionAccountsSyncedAt = Date.now();
  const remote = await kvGetJson<CollectionAccount[]>('aviator:admin:collection_accounts');
  if (remote) collectionAccounts = sanitizeCollectionAccounts(remote);
}

function activeCollectionAccount(method: ManualDepositMethod): CollectionAccount | undefined {
  return collectionAccounts.find(a => a.method === method && a.enabled && a.number && a.accountName);
}

/** Transaction IDs are compared case- and space-insensitively. */
function normalizeTransactionRef(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

async function saveDepositRequest(d: DepositRequest): Promise<void> {
  depositRequests.set(d.id, d);
  if (HAS_KV) {
    await kvSetJson(`aviator:deposit:${d.id}`, d);
    if (d.status === 'pending') await kvCmd('SADD', 'aviator:deposits:pending', d.id);
    else await kvCmd('SREM', 'aviator:deposits:pending', d.id);
  } else {
    persistLocalStore();
  }
}

async function loadDepositRequest(id: string): Promise<DepositRequest | null> {
  if (HAS_KV) {
    const remote = await kvGetJson<DepositRequest>(`aviator:deposit:${id}`);
    if (remote) depositRequests.set(id, remote);
    return remote;
  }
  return depositRequests.get(id) || null;
}

async function loadDepositsByIds(ids: string[]): Promise<DepositRequest[]> {
  if (ids.length === 0) return [];
  if (!HAS_KV) return ids.map(id => depositRequests.get(id)).filter((d): d is DepositRequest => Boolean(d));
  const raw = (await kvCmd<(string | null)[]>('MGET', ...ids.map(id => `aviator:deposit:${id}`))) || [];
  const out: DepositRequest[] = [];
  for (const r of raw) {
    if (!r) continue;
    try {
      out.push(JSON.parse(r) as DepositRequest);
    } catch {
      // skip corrupt record
    }
  }
  return out;
}

const byNewest = (a: DepositRequest, b: DepositRequest) => b.createdAt.localeCompare(a.createdAt);

async function loadPendingDeposits(): Promise<DepositRequest[]> {
  if (!HAS_KV) return Array.from(depositRequests.values()).filter(d => d.status === 'pending').sort(byNewest);
  const ids = (await kvCmd<string[]>('SMEMBERS', 'aviator:deposits:pending')) || [];
  return (await loadDepositsByIds(ids)).filter(d => d.status === 'pending').sort(byNewest);
}

async function loadRecentReviewedDeposits(limit = 25): Promise<DepositRequest[]> {
  if (!HAS_KV) {
    return Array.from(depositRequests.values()).filter(d => d.status !== 'pending').sort(byNewest).slice(0, limit);
  }
  const ids = (await kvCmd<string[]>('LRANGE', 'aviator:deposits:recent', 0, 199)) || [];
  return (await loadDepositsByIds(ids)).filter(d => d.status !== 'pending').sort(byNewest).slice(0, limit);
}

async function loadUserDeposits(uid: string, limit = 10): Promise<DepositRequest[]> {
  if (!HAS_KV) {
    return Array.from(depositRequests.values()).filter(d => d.userId === uid).sort(byNewest).slice(0, limit);
  }
  const ids = (await kvCmd<string[]>('LRANGE', `aviator:user_deposits:${uid}`, 0, limit - 1)) || [];
  return (await loadDepositsByIds(ids)).sort(byNewest);
}

/** Reserves a transaction ID for one deposit forever. False if it was already used. */
async function claimTransactionRef(method: ManualDepositMethod, ref: string, depositId: string): Promise<boolean> {
  if (HAS_KV) {
    const res = await kvCmd<string>('SET', `aviator:deposit_ref:${method}:${ref}`, depositId, 'NX');
    return res === 'OK';
  }
  for (const d of depositRequests.values()) {
    if (d.method === method && d.transactionRef === ref) return false;
  }
  return true;
}

const depositReviewLocks = new Set<string>();
async function acquireDepositReviewLock(id: string): Promise<boolean> {
  if (depositReviewLocks.has(id)) return false;
  if (HAS_KV) {
    const res = await kvCmd<string>('SET', `aviator:deposit_lock:${id}`, '1', 'NX', 'EX', 30);
    if (res !== 'OK') return false;
  }
  depositReviewLocks.add(id);
  return true;
}
async function releaseDepositReviewLock(id: string): Promise<void> {
  depositReviewLocks.delete(id);
  if (HAS_KV) await kvCmd('DEL', `aviator:deposit_lock:${id}`);
}

/* ---------- Manual mobile-money withdrawals ----------
   The amount leaves the wallet at request time and sits "in transit" (it cannot be bet).
   The admin sends the money and marks it paid, or rejects it and it returns to the wallet. */
const withdrawalRequests = new Map<string, WithdrawalRequest>();
let withdrawalSettings: WithdrawalSettings = { processingTime: 'within 24 hours' };
let withdrawalSettingsSyncedAt = 0;

async function syncWithdrawalSettings(forceFresh = false): Promise<void> {
  if (!HAS_KV) return;
  if (!forceFresh && Date.now() - withdrawalSettingsSyncedAt < 3000) return;
  withdrawalSettingsSyncedAt = Date.now();
  const remote = await kvGetJson<WithdrawalSettings>('aviator:admin:withdrawal_settings');
  if (remote?.processingTime) withdrawalSettings = { processingTime: remote.processingTime };
}

async function saveWithdrawalRequest(w: WithdrawalRequest): Promise<void> {
  withdrawalRequests.set(w.id, w);
  if (HAS_KV) {
    await kvSetJson(`aviator:withdrawal:${w.id}`, w);
    if (w.status === 'pending') await kvCmd('SADD', 'aviator:withdrawals:pending', w.id);
    else await kvCmd('SREM', 'aviator:withdrawals:pending', w.id);
  } else {
    persistLocalStore();
  }
}

async function loadWithdrawalRequest(id: string): Promise<WithdrawalRequest | null> {
  if (HAS_KV) {
    const remote = await kvGetJson<WithdrawalRequest>(`aviator:withdrawal:${id}`);
    if (remote) withdrawalRequests.set(id, remote);
    return remote;
  }
  return withdrawalRequests.get(id) || null;
}

async function loadWithdrawalsByIds(ids: string[]): Promise<WithdrawalRequest[]> {
  if (ids.length === 0) return [];
  if (!HAS_KV) return ids.map(id => withdrawalRequests.get(id)).filter((w): w is WithdrawalRequest => Boolean(w));
  const raw = (await kvCmd<(string | null)[]>('MGET', ...ids.map(id => `aviator:withdrawal:${id}`))) || [];
  const out: WithdrawalRequest[] = [];
  for (const r of raw) {
    if (!r) continue;
    try {
      out.push(JSON.parse(r) as WithdrawalRequest);
    } catch {
      // skip corrupt record
    }
  }
  return out;
}

const wNewest = (a: WithdrawalRequest, b: WithdrawalRequest) => b.createdAt.localeCompare(a.createdAt);

async function loadPendingWithdrawals(): Promise<WithdrawalRequest[]> {
  if (!HAS_KV) return Array.from(withdrawalRequests.values()).filter(w => w.status === 'pending').sort(wNewest);
  const ids = (await kvCmd<string[]>('SMEMBERS', 'aviator:withdrawals:pending')) || [];
  return (await loadWithdrawalsByIds(ids)).filter(w => w.status === 'pending').sort(wNewest);
}

async function loadRecentReviewedWithdrawals(limit = 25): Promise<WithdrawalRequest[]> {
  if (!HAS_KV) {
    return Array.from(withdrawalRequests.values()).filter(w => w.status !== 'pending').sort(wNewest).slice(0, limit);
  }
  const ids = (await kvCmd<string[]>('LRANGE', 'aviator:withdrawals:recent', 0, 199)) || [];
  return (await loadWithdrawalsByIds(ids)).filter(w => w.status !== 'pending').sort(wNewest).slice(0, limit);
}

async function loadUserWithdrawals(uid: string, limit = 10): Promise<WithdrawalRequest[]> {
  if (!HAS_KV) {
    return Array.from(withdrawalRequests.values()).filter(w => w.userId === uid).sort(wNewest).slice(0, limit);
  }
  const ids = (await kvCmd<string[]>('LRANGE', `aviator:user_withdrawals:${uid}`, 0, limit - 1)) || [];
  return (await loadWithdrawalsByIds(ids)).sort(wNewest);
}

/**
 * The player's last deposit, as finally confirmed: the newest real deposit in their account
 * currency plus any admin correction to it. Rejected deposits (confirmed 0) are skipped.
 * Returns 0 when the player has never deposited.
 */
async function lastConfirmedDepositAmount(uid: string, currency: CurrencyCode): Promise<number> {
  const entries = (await loadUserLedgerEntriesMerged(uid)).filter(
    e => !e.isDemo && normalizeCurrency(e.currency) === currency
  );
  const corrections = new Map<string, number>();
  for (const e of entries) {
    if (e.type === 'adjustment' && typeof e.depositCorrection === 'number' && e.refId.startsWith('depadj_')) {
      const depRef = e.refId.slice('depadj_'.length);
      corrections.set(depRef, (corrections.get(depRef) || 0) + e.depositCorrection);
    }
  }
  const deposits = entries
    .filter(e => e.type === 'deposit')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const d of deposits) {
    const confirmed = d.amount + (corrections.get(d.refId) || 0);
    if (confirmed > 0) return confirmed;
  }
  return 0;
}

/** Smallest allowed withdrawal: the currency minimum, and at least twice the last deposit. */
function minimumWithdrawal(currency: CurrencyCode, lastDeposit: number): number {
  return Math.max(currencyConfig(currency).minWithdraw, 2 * lastDeposit);
}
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
  dailyDepositLimitCents: currencyConfig('USD').defaultDailyDeposit, // $1,000.00
  dailyWithdrawLimitCents: currencyConfig('USD').defaultDailyWithdraw, // $500.00
  xafDailyDepositLimit: currencyConfig('XAF').defaultDailyDeposit, // 600 000 FCFA
  xafDailyWithdrawLimit: currencyConfig('XAF').defaultDailyWithdraw, // 300 000 FCFA
  updatedAt: new Date(0).toISOString(),
};
let lastKvPaymentLimitsSyncAt = 0;
let localRoundsStateUpdatedAt = 0;
let lastKvRoundsSyncAt = 0;

function userCurrency(user: Pick<UserProfile, 'currency'>): CurrencyCode {
  return normalizeCurrency(user.currency);
}

/** Admin global daily limits for a currency, in that currency's minor units. */
function globalLimitsFor(currency: CurrencyCode): { deposit: number; withdraw: number } {
  if (currency === 'XAF') {
    return {
      deposit: paymentLimits.xafDailyDepositLimit ?? currencyConfig('XAF').defaultDailyDeposit,
      withdraw: paymentLimits.xafDailyWithdrawLimit ?? currencyConfig('XAF').defaultDailyWithdraw,
    };
  }
  return { deposit: paymentLimits.dailyDepositLimitCents, withdraw: paymentLimits.dailyWithdrawLimitCents };
}

function resolveUserWithEffectiveLimits(user: UserProfile): UserProfile {
  const currency = userCurrency(user);
  const global = globalLimitsFor(currency);
  const dailyDepositLimit = user.hasCustomPaymentLimits
    ? user.dailyDepositLimit ?? global.deposit
    : global.deposit;
  const dailyWithdrawLimit = user.hasCustomPaymentLimits
    ? user.dailyWithdrawLimit ?? global.withdraw
    : global.withdraw;
  return {
    ...user,
    currency, // legacy values such as 'GHS' were always played in USD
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
      paymentLimits = { ...paymentLimits, ...remote };
    }
  } catch {
    // Fallback to in-memory limits
  }
}

async function getTodayTransferTotals(
  uid: string,
  currency: CurrencyCode
): Promise<{ depositedTodayCents: number; withdrawnTodayCents: number }> {
  const now = new Date();
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  let depositedTodayCents = 0;
  let withdrawnTodayCents = 0;
  for (const entry of await loadUserLedgerEntriesMerged(uid)) {
    if (entry.isDemo) continue;
    if (normalizeCurrency(entry.currency) !== currency) continue; // limits are per account currency
    const createdMs = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs < todayStartMs) continue;
    if (entry.type === 'deposit') {
      depositedTodayCents += Math.abs(entry.amount);
    } else if (entry.type === 'adjustment' && typeof entry.depositCorrection === 'number') {
      depositedTodayCents += entry.depositCorrection; // admin lowered/rejected a claimed deposit
    } else if (entry.type === 'withdrawal') {
      withdrawnTodayCents += Math.abs(entry.amount);
    } else if (entry.type === 'adjustment' && typeof entry.withdrawalReversal === 'number') {
      withdrawnTodayCents -= entry.withdrawalReversal; // rejected withdrawal returned to the wallet
    }
  }
  return { depositedTodayCents, withdrawnTodayCents };
}

async function loadUserLedgerEntriesMerged(uid: string): Promise<LedgerEntryDoc[]> {
  const byId = new Map<string, LedgerEntryDoc>();
  for (const entry of ledger) {
    if (entry.userId === uid) byId.set(entry.id, entry);
  }
  if (HAS_KV) {
    const kvEntries = (await kvGetJson<LedgerEntryDoc[]>(`aviator:ledger:${uid}`)) || [];
    for (const entry of kvEntries) {
      if (entry?.id && !byId.has(entry.id)) byId.set(entry.id, entry);
    }
  }
  return Array.from(byId.values());
}

// Net real-money loss since UTC midnight: stakes placed minus payouts received (never negative).
async function getTodayRealNetLossCents(uid: string, currency: CurrencyCode): Promise<number> {
  const now = new Date();
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let net = 0;
  for (const entry of await loadUserLedgerEntriesMerged(uid)) {
    if (entry.isDemo) continue;
    if (normalizeCurrency(entry.currency) !== currency) continue;
    if (entry.type !== 'bet' && entry.type !== 'payout' && entry.type !== 'refund') continue;
    const createdMs = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs < todayStartMs) continue;
    net += entry.amount; // bets are negative, payouts/refunds positive
  }
  return Math.max(0, -net);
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
      ...(localStats ? { stats: localStats } : {}),
      // Pending deposits are always kept; reviewed ones only the most recent 500
      deposits: [
        ...Array.from(depositRequests.values()).filter(d => d.status === 'pending'),
        ...Array.from(depositRequests.values())
          .filter(d => d.status !== 'pending')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .slice(-500),
      ],
      collectionAccounts,
      withdrawals: [
        ...Array.from(withdrawalRequests.values()).filter(w => w.status === 'pending'),
        ...Array.from(withdrawalRequests.values())
          .filter(w => w.status !== 'pending')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .slice(-500),
      ],
      withdrawalSettings,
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
      const p = parsed.paymentLimits;
      paymentLimits = {
        dailyDepositLimitCents: Math.max(0, Math.round(p.dailyDepositLimitCents)),
        dailyWithdrawLimitCents: Math.max(0, Math.round(p.dailyWithdrawLimitCents)),
        xafDailyDepositLimit:
          typeof p.xafDailyDepositLimit === 'number' ? Math.max(0, Math.round(p.xafDailyDepositLimit)) : paymentLimits.xafDailyDepositLimit,
        xafDailyWithdrawLimit:
          typeof p.xafDailyWithdrawLimit === 'number' ? Math.max(0, Math.round(p.xafDailyWithdrawLimit)) : paymentLimits.xafDailyWithdrawLimit,
        updatedBy: p.updatedBy,
        updatedAt: parsed.paymentLimits.updatedAt || new Date().toISOString(),
      };
    }
    if (Array.isArray(parsed.deposits)) {
      for (const d of parsed.deposits) {
        if (d?.id) depositRequests.set(d.id, d);
      }
    }
    if (Array.isArray(parsed.collectionAccounts)) {
      collectionAccounts = sanitizeCollectionAccounts(parsed.collectionAccounts);
    }
    if (Array.isArray(parsed.withdrawals)) {
      for (const w of parsed.withdrawals) {
        if (w?.id) withdrawalRequests.set(w.id, w);
      }
    }
    if (parsed.withdrawalSettings?.processingTime) {
      withdrawalSettings = { processingTime: String(parsed.withdrawalSettings.processingTime).slice(0, 80) };
    }
    if (parsed.stats && typeof parsed.stats.trackingSince === 'string') {
      const s = { trackingSince: parsed.stats.trackingSince } as PlatformStats;
      for (const f of STAT_FIELDS) s[f] = Number(parsed.stats[f]) || 0;
      localStats = s;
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

async function scanKvKeys(pattern: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor = '0';
  let guard = 0;
  do {
    const result = await kvCmd<[string, string[]]>('SCAN', cursor, 'MATCH', pattern, 'COUNT', 1000);
    if (!result) break;
    cursor = String(result[0]);
    keys.push(...result[1]);
  } while (cursor !== '0' && ++guard < 100);
  return keys;
}

// Every stored account, read fresh from the database (not the in-memory cache, not the
// users index, which can miss accounts). Short cache so the 1.2s admin poll stays cheap.
let allUsersCache: { at: number; users: UserProfile[] } | null = null;
async function loadAllKnownUsers(forceFresh = false): Promise<UserProfile[]> {
  if (HAS_KV) {
    if (!forceFresh && allUsersCache && Date.now() - allUsersCache.at < 3000) {
      return allUsersCache.users.map(resolveUserWithEffectiveLimits);
    }
    const keys = (await scanKvKeys('aviator:user:*')).filter(k => /^aviator:user:[^:]+$/.test(k));
    const fresh: UserProfile[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const values = (await kvCmd<(string | null)[]>('MGET', ...chunk)) || [];
      for (const raw of values) {
        if (!raw) continue;
        try {
          const u = JSON.parse(raw) as UserProfile;
          if (!u?.uid) continue;
          if (isAdminEmail(u.email)) u.role = 'admin';
          users.set(u.uid, u);
          fresh.push(u);
        } catch {
          // Skip malformed record
        }
      }
    }
    allUsersCache = { at: Date.now(), users: fresh };
    return fresh.map(resolveUserWithEffectiveLimits);
  }
  return Array.from(users.values()).map(resolveUserWithEffectiveLimits);
}

/* ----------------------------------------------------
   PLATFORM STATS (persistent counters for the admin dashboard)
   Real players only: simulated bots and the built-in demo account are excluded.
---------------------------------------------------- */
// Money totals are kept per currency (never summed across USD and XAF). USD keeps the original
// field names so counters already stored stay valid; XAF uses the same names with an _XAF suffix.
const MONEY_STAT_BASE = [
  'realWageredCents',
  'realPayoutCents',
  'demoWageredCents',
  'demoPayoutCents',
  'realDepositsCents',
  'realWithdrawalsCents',
] as const;
type MoneyStatBase = (typeof MONEY_STAT_BASE)[number];
const STAT_FIELDS = [
  'betsPlaced',
  'realBetsPlaced',
  ...MONEY_STAT_BASE,
  ...MONEY_STAT_BASE.map(f => `${f}_XAF` as const),
] as const;
type StatField = (typeof STAT_FIELDS)[number];

function moneyField(base: MoneyStatBase, currency: CurrencyCode): StatField {
  return currency === 'XAF' ? (`${base}_XAF` as StatField) : base;
}
type PlatformStats = Record<StatField, number> & { trackingSince: string };
const KV_STATS_KEY = 'aviator:stats';
let localStats: PlatformStats | null = null;

function isTrackedPlayer(uid: string): boolean {
  return !uid.startsWith('bot_') && uid !== DEFAULT_DEMO_USER_ID;
}

function emptyStats(): PlatformStats {
  const s = { trackingSince: new Date().toISOString() } as PlatformStats;
  for (const f of STAT_FIELDS) s[f] = 0;
  return s;
}

/** Stat changes caused by one ledger entry (legacy entries without a currency are USD). */
function ledgerStatDeltas(e: LedgerEntryDoc): Partial<Record<StatField, number>> {
  const c = normalizeCurrency(e.currency);
  if (e.type === 'bet') {
    return e.isDemo
      ? { betsPlaced: 1, [moneyField('demoWageredCents', c)]: -e.amount }
      : { betsPlaced: 1, realBetsPlaced: 1, [moneyField('realWageredCents', c)]: -e.amount };
  }
  if (e.type === 'payout') {
    return { [moneyField(e.isDemo ? 'demoPayoutCents' : 'realPayoutCents', c)]: e.amount };
  }
  if (e.type === 'deposit' && !e.isDemo) return { [moneyField('realDepositsCents', c)]: e.amount };
  if (e.type === 'adjustment' && !e.isDemo && typeof e.depositCorrection === 'number') {
    return { [moneyField('realDepositsCents', c)]: e.depositCorrection };
  }
  if (e.type === 'adjustment' && !e.isDemo && typeof e.withdrawalReversal === 'number') {
    return { [moneyField('realWithdrawalsCents', c)]: -e.withdrawalReversal };
  }
  if (e.type === 'withdrawal' && !e.isDemo) return { [moneyField('realWithdrawalsCents', c)]: -e.amount };
  return {};
}

function statsFromLedger(entries: LedgerEntryDoc[]): PlatformStats {
  const s = emptyStats();
  let earliest = Infinity;
  for (const e of entries) {
    if (!isTrackedPlayer(e.userId)) continue;
    const t = new Date(e.createdAt).getTime();
    if (Number.isFinite(t) && t < earliest) earliest = t;
    for (const [field, value] of Object.entries(ledgerStatDeltas(e)) as [StatField, number][]) {
      s[field] += value;
    }
  }
  if (Number.isFinite(earliest)) s.trackingSince = new Date(earliest).toISOString();
  return s;
}

/** Record activity. Fire-and-forget so it never slows a bet or payout. */
function recordStats(uid: string, deltas: Partial<Record<StatField, number>>): void {
  if (!isTrackedPlayer(uid)) return;
  const entries = Object.entries(deltas).filter(([, v]) => typeof v === 'number' && v !== 0) as [StatField, number][];
  if (entries.length === 0) return;
  if (HAS_KV) {
    void Promise.all(entries.map(([f, v]) => kvCmd('HINCRBY', KV_STATS_KEY, f, Math.round(v))));
  } else {
    if (!localStats) {
      // First use: the ledger already contains the entry being recorded, so derive and stop
      localStats = statsFromLedger(ledger);
    } else {
      for (const [f, v] of entries) localStats[f] += Math.round(v);
    }
    persistLocalStore();
  }
}

async function loadPlatformStats(): Promise<PlatformStats> {
  if (!HAS_KV) {
    if (!localStats) localStats = statsFromLedger(ledger);
    return localStats;
  }
  const flat = (await kvCmd<string[]>('HGETALL', KV_STATS_KEY)) || [];
  const map: Record<string, string> = {};
  for (let i = 0; i + 1 < flat.length; i += 2) map[flat[i]] = flat[i + 1];
  if (map.trackingSince) {
    const s = { trackingSince: map.trackingSince } as PlatformStats;
    for (const f of STAT_FIELDS) s[f] = Number(map[f] || 0);
    return s;
  }
  // First run: back-fill once from every player's stored ledger (one instance wins the lock)
  const gotLock = await kvCmd<string>('SET', `${KV_STATS_KEY}:backfill_lock`, '1', 'NX', 'EX', 60);
  const allUsers = await loadAllKnownUsers(true);
  const ledgerKeys = allUsers.filter(u => isTrackedPlayer(u.uid)).map(u => `aviator:ledger:${u.uid}`);
  const entries: LedgerEntryDoc[] = [];
  for (let i = 0; i < ledgerKeys.length; i += 100) {
    const values = (await kvCmd<(string | null)[]>('MGET', ...ledgerKeys.slice(i, i + 100))) || [];
    for (const raw of values) {
      if (!raw) continue;
      try {
        entries.push(...(JSON.parse(raw) as LedgerEntryDoc[]));
      } catch {
        // Skip malformed ledger
      }
    }
  }
  const s = statsFromLedger(entries);
  if (gotLock === 'OK') {
    const args: (string | number)[] = ['HSET', KV_STATS_KEY, 'trackingSince', s.trackingSince];
    for (const f of STAT_FIELDS) args.push(f, s[f]);
    await kvCmd(...args);
  }
  return s;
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
  // Stamp the account currency so amounts are never misread after a currency switch
  if (!entry.currency) {
    entry.currency = normalizeCurrency(users.get(entry.userId)?.currency);
  }
  ledger.push(entry);
  // Every money movement passes through here, so this keeps admin stats exact
  recordStats(entry.userId, ledgerStatDeltas(entry));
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

function createAuthMiddleware(scope: SessionScope) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) =>
    authenticateRequest(scope, req, res, next);
}

async function authenticateRequest(
  scope: SessionScope,
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : null;
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[COOKIE_CONFIG[scope].name] || null;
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
      clearSessionCookie(req, res, scope);
      res.status(401).json({
        error: 'Session expired or invalid. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
      return;
    }

    const session = sessions.get(token) || (await verifySignedSessionToken(token));
    if (!session || session.expiresAt < Date.now()) {
      if (sessions.has(token)) sessions.delete(token);
      clearSessionCookie(req, res, scope);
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

    if (session.scope !== scope) {
      res.status(scope === 'admin' ? 403 : 401).json({
        error:
          scope === 'admin'
            ? 'Admin session required. Please sign in on the admin login page.'
            : 'This session is not valid for player access. Please sign in again.',
        code: scope === 'admin' ? 'ADMIN_SESSION_REQUIRED' : 'SESSION_INVALID',
      });
      return;
    }

    const user = await loadUserById(session.uid);
    if (!user) {
      sessions.delete(token);
      clearSessionCookie(req, res, scope);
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

const requireAuth = createAuthMiddleware('player');
const requireAdminAuth = createAuthMiddleware('admin');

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
    balance: 0, // No unbacked real cash: admin accounts start empty (no deposit ledger entry exists)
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
      currency: 'USD',
      createdAt: new Date().toISOString(),
    });
  }
}

/*
 * Canonical round schedule.
 *
 * On Vercel every request may hit a different serverless instance, and instances are frozen
 * between requests, so there is no shared game loop. To keep every instance in agreement the
 * schedule is a pure function of time: time is split into fixed windows, each window's first
 * round opens exactly at the window start, and each following round opens when the previous
 * one's cooldown ends. A round that would not finish inside its window is not created; the
 * next round opens at the next window start instead. Any instance, whatever it saw before,
 * can therefore rebuild the same rounds (same ids, seeds and times) from the window start.
 */
const SCHEDULE_WINDOW_MS = 6 * 60 * 60 * 1000;

function scheduleWindowStart(t: number): number {
  return Math.floor(t / SCHEDULE_WINDOW_MS) * SCHEDULE_WINDOW_MS;
}

function firstNonceOfWindow(windowStart: number): number {
  return Math.floor(windowStart / 10000) + 1;
}

/** End of a round (cooldown included) if it opens at `opensAt` with `nonce` and the auto crash point. */
function autoRoundEnd(opensAt: number, nonce: number): number {
  const serverSeed = crypto
    .createHmac('sha256', ROUND_SEED_SECRET)
    .update(`seed:${opensAt}:${nonce}`)
    .digest('hex');
  const crashPoint = computeAutoCrashPoint(serverSeed, nonce);
  const flightMs = Math.round(getFlightDurationSeconds(crashPoint, GAME_CONFIG.GROWTH_RATE) * 1000);
  return opensAt + GAME_CONFIG.BETTING_DURATION_MS + flightMs + GAME_CONFIG.COOLDOWN_MS;
}

/** Where the round after `prev` opens, and its nonce, following the canonical schedule. */
function nextRoundSlot(prev: RoundDoc): { opensAt: number; nonce: number } {
  const prevEnd = prev.crashTime + GAME_CONFIG.COOLDOWN_MS;
  const windowEnd = scheduleWindowStart(prev.bettingOpensAt) + SCHEDULE_WINDOW_MS;
  const nonce = prev.nonce + 1;
  if (prevEnd < windowEnd && autoRoundEnd(prevEnd, nonce) <= windowEnd) {
    return { opensAt: prevEnd, nonce };
  }
  // Does not fit in this window: the next window starts fresh. (Only a manual override can
  // make prevEnd pass the window end; never overlap it.)
  return { opensAt: Math.max(windowEnd, prevEnd), nonce: firstNonceOfWindow(windowEnd) };
}

// Ensure round queue is kept full (and catches up immediately after serverless cold starts)
function syncRounds() {
  const now = Date.now();
  const currentWindow = scheduleWindowStart(now);

  let latest: RoundDoc | undefined;
  for (const r of rounds.values()) {
    if (!latest || r.bettingOpensAt > latest.bettingOpensAt) latest = r;
  }
  // Cold start, or this instance was frozen past a window boundary: rebuild from the
  // current window start, exactly as every other instance does.
  const rebuild =
    !latest ||
    (scheduleWindowStart(latest.bettingOpensAt) < currentWindow &&
      latest.crashTime + GAME_CONFIG.COOLDOWN_MS <= currentWindow);

  let upcoming = rebuild
    ? 0
    : Array.from(rounds.values()).filter(r => r.crashTime + GAME_CONFIG.COOLDOWN_MS > now).length;
  let createdWithManualControl = false;
  if (rebuild) latest = undefined;

  while (upcoming < 3) {
    const slot = latest
      ? nextRoundSlot(latest)
      : { opensAt: currentWindow, nonce: firstNonceOfWindow(currentWindow) };
    const isFuture = slot.opensAt > now;
    const existing = rounds.get(`rnd_${slot.opensAt}_${slot.nonce}`);
    if (
      !existing &&
      isFuture &&
      crashControl.mode === 'manual' &&
      (crashControl.queuedCrashPoints.length > 0 || crashControl.pinnedCrashPoint !== null)
    ) {
      createdWithManualControl = true;
    }
    const r = existing ?? createNextRound(slot.opensAt, slot.nonce, isFuture);
    // Only seed bot bets for recent / active rounds to keep memory lean
    if (r.crashTime + GAME_CONFIG.COOLDOWN_MS > now - 120000 && !bets.has(`bot_${r.roundId}_0`)) {
      seedBotBets(r.roundId);
    }
    if (r.crashTime + GAME_CONFIG.COOLDOWN_MS > now) upcoming++;
    latest = r;
  }
  if (rebuild) {
    // Drop rounds a frozen instance had from older windows' future (never seen by players here)
    for (const r of Array.from(rounds.values())) {
      if (r.status === 'scheduled' && r.bettingOpensAt < currentWindow) {
        rounds.delete(r.roundId);
        roundSecrets.delete(r.roundId);
      }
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
            const payout = Math.min(Math.floor(bet.amount * bet.autoCashout), currencyConfig(bet.currency).maxPayout);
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
              const payout = Math.min(Math.floor(bet.amount * bet.autoCashout), currencyConfig(bet.currency).maxPayout);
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

  if (createdWithManualControl) {
    void persistCrashAndRoundsState();
  }

  pruneOldRounds();
}

// Keep memory bounded on long-running servers: retain the newest crashed rounds (enough for
// history and audit views) and drop older rounds, their secrets, and their simulated bot bets.
const MAX_RETAINED_CRASHED_ROUNDS = 200;
function pruneOldRounds(): void {
  if (rounds.size <= MAX_RETAINED_CRASHED_ROUNDS + 50) return;
  const crashed = Array.from(rounds.values())
    .filter(r => r.status === 'crashed')
    .sort((a, b) => b.crashTime - a.crashTime);
  const stale = crashed.slice(MAX_RETAINED_CRASHED_ROUNDS);
  if (stale.length === 0) return;
  const staleIds = new Set(stale.map(r => r.roundId));
  for (const id of staleIds) {
    rounds.delete(id);
    roundSecrets.delete(id);
  }
  for (const [betId, bet] of bets) {
    if (bet.userId.startsWith('bot_') && staleIds.has(bet.roundId)) {
      bets.delete(betId);
    }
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
  // crashTime must also be hidden: crashTime - startTime reveals the crash multiplier.
  const isActiveCrashed = active.status === 'crashed';
  const sanitizedActive: RoundDoc = {
    ...active,
    crashTime: isActiveCrashed ? active.crashTime : 0,
    crashPoint: isActiveCrashed ? active.crashPoint : undefined,
    revealedSeed: isActiveCrashed ? active.revealedSeed : undefined,
  };

  // Next scheduled rounds: only public commitment data. Their opening times are derived
  // from the current round's crashTime, so exposing them would leak the crash point.
  const nextRounds = allRounds
    .filter(r => r.bettingOpensAt > now)
    .sort((a, b) => a.bettingOpensAt - b.bettingOpensAt)
    .slice(0, 3)
    .map(r => ({
      roundId: r.roundId,
      nonce: r.nonce,
      seedHash: r.seedHash,
      status: r.status,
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
  syncRounds();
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
    currency: normalizeCurrency(b.currency),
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
    res.status(400).json({ error: zodErrorMessage(parseResult.error) });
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

  // Rate limit per panel, so both panels (e.g. Auto-Bet on each) can bet in the same instant
  const now = Date.now();
  const rateKey = `${userId}:${panelIndex}`;
  const lastBet = userLastBetTime.get(rateKey) || 0;
  if (now - lastBet < GAME_CONFIG.RATE_LIMIT_BET_MS) {
    res.status(429).json({ error: 'Bet rate limit exceeded. Please wait a moment.' });
    return;
  }
  userLastBetTime.set(rateKey, now);

  if (user.selfExcludedUntil && new Date(user.selfExcludedUntil).getTime() > now) {
    res.status(403).json({ error: 'Account is under self-exclusion cooling-off period.' });
    return;
  }

  // Check betting limits
  const currency = userCurrency(user);
  const cfg = currencyConfig(currency);
  if (amountCents < cfg.minBet || amountCents > cfg.maxBet) {
    res.status(400).json({
      error: `Bet amount must be between ${formatMoney(cfg.minBet, currency)} and ${formatMoney(cfg.maxBet, currency)}.`,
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

  // Enforce player-set daily loss limit on real-money play (worst case: this stake is lost)
  if (!isDemo && typeof user.dailyLossLimit === 'number' && user.dailyLossLimit > 0) {
    const netLossTodayCents = await getTodayRealNetLossCents(userId, currency);
    if (netLossTodayCents + amountCents > user.dailyLossLimit) {
      const remaining = Math.max(0, user.dailyLossLimit - netLossTodayCents);
      res.status(400).json({
        error: `This bet would exceed your daily loss limit of ${formatMoney(user.dailyLossLimit, currency)} (${formatMoney(remaining, currency)} left today).`,
      });
      return;
    }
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
    currency,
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
    res.status(400).json({ error: zodErrorMessage(parseResult.error) });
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

  // Cap at max payout for the bet's currency
  payoutAmount = Math.min(payoutAmount, currencyConfig(bet.currency).maxPayout);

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
  const topupAmount = currencyConfig(user.currency).topUpDemo; // $1,000.00 or 600 000 FCFA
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
    res.status(400).json({ error: zodErrorMessage(parseResult.error) });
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
    res.status(400).json({ error: zodErrorMessage(parseResult.error) });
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

// Switch the account currency (USD <-> XAF). Real cash is never converted: the switch is only
// allowed with a zero real balance and no bet in play. Demo credits are converted at the fixed rate.
const CurrencySwitchSchema = z.object({
  currency: z.enum(SUPPORTED_CURRENCIES as unknown as [CurrencyCode, ...CurrencyCode[]]),
});

app.post('/api/user/currency', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = CurrencySwitchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose USD or XAF.' });
    return;
  }
  const user = req.authUser!;
  const from = userCurrency(user);
  const to = parsed.data.currency;
  if (from === to) {
    res.json({ success: true, user: resolveUserWithEffectiveLimits(user) });
    return;
  }
  if (user.uid === DEFAULT_DEMO_USER_ID) {
    res.status(403).json({ error: 'The shared demo account stays in USD. Create your own account to play in XAF.' });
    return;
  }
  if (user.pendingDepositId) {
    res.status(400).json({ error: 'Wait for your pending deposit to be approved before changing currency.' });
    return;
  }
  if (user.pendingWithdrawalId) {
    res.status(400).json({ error: 'Wait for your withdrawal in transit to be completed before changing currency.' });
    return;
  }
  if (user.balance !== 0) {
    res.status(400).json({
      error: `Withdraw your real balance (${formatMoney(user.balance, from)}) before changing currency.`,
    });
    return;
  }
  const inPlay = (await loadUserRecentBets(user.uid)).some(b => b.status === 'placed');
  if (inPlay) {
    res.status(400).json({ error: 'Wait for your current bets to settle before changing currency.' });
    return;
  }

  await syncPaymentLimitsWithKv(true);
  const fromCfg = currencyConfig(from);
  const toCfg = currencyConfig(to);
  const oldDemo = user.demoBalance;
  user.currency = to;
  user.demoBalance = convertMinor(oldDemo, from, to);
  user.dailyLossLimit =
    user.dailyLossLimit === undefined || user.dailyLossLimit === fromCfg.defaultDailyLoss
      ? toCfg.defaultDailyLoss
      : convertMinor(user.dailyLossLimit, from, to);
  // Admin-set custom limits were set in the old currency: drop them back to the new currency's globals
  const limits = globalLimitsFor(to);
  user.hasCustomPaymentLimits = false;
  user.dailyDepositLimit = limits.deposit;
  user.dailyWithdrawLimit = limits.withdraw;
  user.updatedAt = new Date().toISOString();
  await saveUserRecord(user);

  await appendLedgerEntry({
    id: `led_${crypto.randomUUID()}`,
    userId: user.uid,
    type: 'adjustment',
    amount: 0, // re-denomination only: no credits added or removed
    balanceAfter: user.demoBalance,
    refId: `currency_switch_${from}_${to}_from_${oldDemo}`,
    isDemo: true,
    currency: to,
    createdAt: new Date().toISOString(),
  });

  res.json({
    success: true,
    message: `Account currency changed to ${to}. Demo credits converted: ${formatMoney(oldDemo, from)} → ${formatMoney(user.demoBalance, to)}.`,
    user: resolveUserWithEffectiveLimits(user),
  });
});

// Admin Dashboard Overview & Crash Predictor State (Authenticated Admin Only)
app.get('/api/admin/overview', requireAdminAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  await Promise.all([
    syncRoundsStateWithKv(true),
    syncPaymentLimitsWithKv(true),
    syncCollectionAccounts(),
    syncWithdrawalSettings(),
  ]);
  syncRounds();

  const [knownUsers, platform, pendingDeposits, reviewedDeposits] = await Promise.all([
    loadAllKnownUsers(),
    loadPlatformStats(),
    loadPendingDeposits(),
    loadRecentReviewedDeposits(),
  ]);
  const [pendingWithdrawals, reviewedWithdrawals] = await Promise.all([
    loadPendingWithdrawals(),
    loadRecentReviewedWithdrawals(),
  ]);
  // Withdrawal totals count money actually paid out: requests still in transit are listed apart
  const inTransitSum = (c: CurrencyCode) =>
    pendingWithdrawals.filter(w => w.currency === c).reduce((acc, w) => acc + w.amount, 0);
  // Deposit totals below count confirmed money only: claims still awaiting review are listed apart
  const pendingSum = (c: CurrencyCode) =>
    pendingDeposits.filter(d => d.currency === c).reduce((acc, d) => acc + d.claimedAmount, 0);
  const now = Date.now();
  // Real players only: the built-in demo account and simulated bots are excluded from stats
  const realPlayers = knownUsers.filter(u => isTrackedPlayer(u.uid) && u.role !== 'admin');
  const allRounds = Array.from(rounds.values()).sort((a, b) => a.bettingOpensAt - b.bettingOpensAt);

  let active = allRounds.find(r => r.status === 'flying' || r.status === 'betting');
  if (!active) {
    active = [...allRounds]
      .reverse()
      .find(r => r.status === 'crashed' && now < r.crashTime + GAME_CONFIG.COOLDOWN_MS);
  }
  const activeSecret = active ? roundSecrets.get(active.roundId) : undefined;

  // Player bets on the live round, from storage (memory counters miss other instances)
  const activeBetTotals = { totalBets: 0, totalWagered: 0, totalPayout: 0 };
  if (active) {
    const merged = new Map<string, BetDoc>();
    for (const b of bets.values()) {
      if (b.roundId === active.roundId && !b.userId.startsWith('bot_')) merged.set(b.betId, b);
    }
    if (HAS_KV) {
      for (const b of (await kvGetJson<BetDoc[]>(`aviator:round_bets:${active.roundId}`)) || []) {
        if (!b.userId.startsWith('bot_')) merged.set(b.betId, b);
      }
    }
    // Mixed USD/XAF bets: report the live round in USD cents (XAF converted at the indicative rate)
    for (const b of merged.values()) {
      const c = normalizeCurrency(b.currency);
      activeBetTotals.totalBets += 1;
      activeBetTotals.totalWagered += convertMinor(b.amount, c, 'USD');
      activeBetTotals.totalPayout += convertMinor(b.payoutAmount || 0, c, 'USD');
    }
  }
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
      totalUsers: realPlayers.length,
      totalRealBalanceCents: realPlayers
        .filter(u => userCurrency(u) === 'USD')
        .reduce((acc, u) => acc + (u.balance || 0), 0),
      totalBetsPlaced: platform.betsPlaced,
      // Same figures for XAF accounts, in whole francs (never mixed into the USD totals)
      xaf: {
        players: realPlayers.filter(u => userCurrency(u) === 'XAF').length,
        totalRealBalance: realPlayers
          .filter(u => userCurrency(u) === 'XAF')
          .reduce((acc, u) => acc + (u.balance || 0), 0),
        realWagered: platform.realWageredCents_XAF,
        realPayout: platform.realPayoutCents_XAF,
        realGGR: platform.realWageredCents_XAF - platform.realPayoutCents_XAF,
        demoGGR: platform.demoWageredCents_XAF - platform.demoPayoutCents_XAF,
        realDeposits: platform.realDepositsCents_XAF - pendingSum('XAF'),
        realWithdrawals: platform.realWithdrawalsCents_XAF - inTransitSum('XAF'),
        pendingDeposits: pendingSum('XAF'),
        withdrawalsInTransit: inTransitSum('XAF'),
      },
      pendingWithdrawalsCount: pendingWithdrawals.length,
      withdrawalsInTransitCents: inTransitSum('USD'),
      pendingDepositsCount: pendingDeposits.length,
      pendingDepositsCents: pendingSum('USD'),
      realBetsPlaced: platform.realBetsPlaced,
      realWageredCents: platform.realWageredCents,
      realPayoutCents: platform.realPayoutCents,
      realGGRCents: platform.realWageredCents - platform.realPayoutCents,
      demoGGRCents: platform.demoWageredCents - platform.demoPayoutCents,
      realDepositsCents: platform.realDepositsCents - pendingSum('USD'),
      realWithdrawalsCents: platform.realWithdrawalsCents - inTransitSum('USD'),
      statsTrackingSince: platform.trackingSince,
      houseEdge: GAME_CONFIG.DEFAULT_HOUSE_EDGE,
      growthRate: GAME_CONFIG.GROWTH_RATE,
    },
    crashControl,
    paymentLimits,
    collectionAccounts,
    deposits: { pending: pendingDeposits, recent: reviewedDeposits },
    withdrawals: { pending: pendingWithdrawals, recent: reviewedWithdrawals },
    withdrawalSettings,
    usersSummary: [...knownUsers]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(u => ({
      uid: u.uid,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      isDemoAccount: u.uid === DEFAULT_DEMO_USER_ID,
      createdAt: u.createdAt,
      balance: u.balance,
      demoBalance: u.demoBalance,
      currency: userCurrency(u),
      dailyDepositLimit: u.hasCustomPaymentLimits
        ? u.dailyDepositLimit ?? globalLimitsFor(userCurrency(u)).deposit
        : globalLimitsFor(userCurrency(u)).deposit,
      dailyWithdrawLimit: u.hasCustomPaymentLimits
        ? u.dailyWithdrawLimit ?? globalLimitsFor(userCurrency(u)).withdraw
        : globalLimitsFor(userCurrency(u)).withdraw,
      hasCustomPaymentLimits: Boolean(u.hasCustomPaymentLimits),
    })),
    serverTime: now,
    activeRound: active
      ? {
          ...active,
          ...activeBetTotals,
          currentMultiplier: activeCurrentMultiplier,
          crashPoint: activeSecret?.crashPoint ?? active.crashPoint ?? 1.0,
          isManualOverride: Boolean(activeSecret?.isManualOverride),
        }
      : null,
    upcomingRounds,
    // Rounds that have actually opened (upcoming ones are listed separately above)
    recentRoundsWithSecrets: allRounds
      .filter(r => r.bettingOpensAt <= now)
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
  // USD limits are in cents; for set_user they are in the target player's own currency
  dailyDepositLimitCents: z.number().int().min(0).max(1000000000).optional(),
  dailyWithdrawLimitCents: z.number().int().min(0).max(1000000000).optional(),
  // Global XAF limits, in whole francs (set_global only; omitted = unchanged)
  xafDailyDepositLimit: z.number().int().min(0).max(1000000000).optional(),
  xafDailyWithdrawLimit: z.number().int().min(0).max(1000000000).optional(),
  userId: z.string().min(1).optional(),
});

app.post('/api/admin/payment-limits', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  await syncPaymentLimitsWithKv(true);
  const parsed = AdminPaymentLimitsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid limit settings.' });
    return;
  }

  const adminEmail = req.authUser?.email || 'admin';
  const {
    action,
    dailyDepositLimitCents,
    dailyWithdrawLimitCents,
    xafDailyDepositLimit,
    xafDailyWithdrawLimit,
    userId,
  } = parsed.data;

  if (action === 'set_global') {
    if (dailyDepositLimitCents === undefined || dailyWithdrawLimitCents === undefined) {
      res.status(400).json({ error: 'Both daily deposit and withdrawal limits are required.' });
      return;
    }
    paymentLimits = {
      ...paymentLimits,
      dailyDepositLimitCents,
      dailyWithdrawLimitCents,
      ...(xafDailyDepositLimit !== undefined ? { xafDailyDepositLimit } : {}),
      ...(xafDailyWithdrawLimit !== undefined ? { xafDailyWithdrawLimit } : {}),
      updatedBy: adminEmail,
      updatedAt: new Date().toISOString(),
    };
    await persistPaymentLimits();

    // Update non-custom users in memory/store so cached objects reflect latest global limits
    const allUsers = await loadAllKnownUsers(true);
    for (const u of allUsers) {
      if (!u.hasCustomPaymentLimits) {
        const rawUser = users.get(u.uid);
        if (rawUser) {
          const limits = globalLimitsFor(userCurrency(rawUser));
          rawUser.dailyDepositLimit = limits.deposit;
          rawUser.dailyWithdrawLimit = limits.withdraw;
          rawUser.updatedAt = new Date().toISOString();
          await saveUserRecord(rawUser);
        }
      }
    }

    const xaf = globalLimitsFor('XAF');
    res.json({
      success: true,
      message:
        `Global limits set: USD ${formatMoney(dailyDepositLimitCents, 'USD')}/day deposit & ` +
        `${formatMoney(dailyWithdrawLimitCents, 'USD')}/day withdraw; XAF ${formatMoney(xaf.deposit, 'XAF')}/day deposit & ` +
        `${formatMoney(xaf.withdraw, 'XAF')}/day withdraw.`,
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
  const targetCurrency = userCurrency(targetUser);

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
      message: `Custom limits saved for ${targetUser.email}: ${formatMoney(dailyDepositLimitCents, targetCurrency)}/day deposit & ${formatMoney(dailyWithdrawLimitCents, targetCurrency)}/day withdraw.`,
      paymentLimits,
    });
    return;
  }

  // reset_user -> inherit the global limits for the player's currency
  const limits = globalLimitsFor(targetCurrency);
  targetUser.hasCustomPaymentLimits = false;
  targetUser.dailyDepositLimit = limits.deposit;
  targetUser.dailyWithdrawLimit = limits.withdraw;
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

app.post('/api/admin/crash-control', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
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
  // Account currency: USD or XAF. Any other value (e.g. a local currency we don't support yet) plays in USD.
  currency: z.string().default('USD').transform(c => normalizeCurrency(c)),
  ageVerified: z.boolean().refine(val => val === true, 'You must be 18+ to create an account'),
});

app.post('/api/auth/register', async (req: Request, res: Response) => {
  const result = RegisterSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: zodErrorMessage(result.error, 'Invalid registration data') });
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
  if (phone) {
    const phoneOwner = await findUserByIdentifier(phone);
    if (phoneOwner) {
      res.status(409).json({ error: 'This phone number is already linked to another account. Please log in.' });
      return;
    }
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
    demoBalance: currencyConfig(currency).initialDemo, // $1,000.00 or 600 000 FCFA of demo credits
    isRealMoney: false,
    isVerified: true,
    ageVerified: true,
    dateOfBirth: '1998-06-15',
    kycStatus: 'verified',
    role: isAdminEmail(normalizedEmail) ? 'admin' : 'user',
    selfExcludedUntil: null,
    dailyDepositLimit: globalLimitsFor(currency).deposit,
    dailyWithdrawLimit: globalLimitsFor(currency).withdraw,
    dailyLossLimit: currencyConfig(currency).defaultDailyLoss,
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
    amount: newUser.demoBalance,
    balanceAfter: newUser.demoBalance,
    refId: 'signup_bonus',
    isDemo: true,
    currency,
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

// Per identifier+IP brute-force throttle: 8 failures within 15 minutes locks sign-in for 15 minutes.
const LOGIN_MAX_FAILURES = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const failedLoginAttempts = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

function getLoginLockRemainingMs(key: string): number {
  const entry = failedLoginAttempts.get(key);
  if (!entry) return 0;
  const now = Date.now();
  if (entry.lockedUntil > now) return entry.lockedUntil - now;
  if (now - entry.firstAt > LOGIN_WINDOW_MS) failedLoginAttempts.delete(key);
  return 0;
}

function recordFailedLogin(key: string): void {
  const now = Date.now();
  const entry = failedLoginAttempts.get(key);
  if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
    failedLoginAttempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }
  entry.count += 1;
  if (entry.count >= LOGIN_MAX_FAILURES) {
    entry.lockedUntil = now + LOGIN_WINDOW_MS;
  }
}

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

  const throttleKey = `${identifier.trim().toLowerCase()}|${req.ip || 'unknown'}`;
  const lockedForMs = getLoginLockRemainingMs(throttleKey);
  if (lockedForMs > 0) {
    res.status(429).json({
      error: `Too many failed sign-in attempts. Try again in ${Math.ceil(lockedForMs / 60000)} minute(s).`,
      code: 'LOGIN_RATE_LIMITED',
    });
    return;
  }

  const found = await findUserByIdentifier(identifier);
  if (!found) {
    recordFailedLogin(throttleKey);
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
    recordFailedLogin(throttleKey);
    res.status(401).json({ error: 'Incorrect password. Please try again.' });
    return;
  }
  failedLoginAttempts.delete(throttleKey);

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
   ADMIN AUTHENTICATION (separate, short-lived admin-scoped session)
---------------------------------------------------- */
const AdminLoginSchema = z.object({
  email: z.string().trim().min(3, 'Admin email required'),
  password: z.string().min(1, 'Password required'),
});

app.post('/api/admin/auth/login', async (req: Request, res: Response) => {
  const parsed = AdminLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error) });
    return;
  }
  const { email, password } = parsed.data;

  const throttleKey = `admin|${email.toLowerCase()}|${req.ip || 'unknown'}`;
  const lockedForMs = getLoginLockRemainingMs(throttleKey);
  if (lockedForMs > 0) {
    res.status(429).json({
      error: `Too many failed admin sign-in attempts. Try again in ${Math.ceil(lockedForMs / 60000)} minute(s).`,
      code: 'LOGIN_RATE_LIMITED',
    });
    return;
  }

  const found = await findUserByIdentifier(email);
  if (found && isAdminEmail(found.user.email) && found.user.role !== 'admin') {
    found.user.role = 'admin';
    found.user.updatedAt = new Date().toISOString();
    await saveUserRecord(found.user);
  }
  // One generic message for unknown account, wrong password, and non-admin account,
  // so the admin login cannot be used to discover which emails are admins.
  if (!found || !verifyPassword(password, found.passwordHash) || found.user.role !== 'admin') {
    recordFailedLogin(throttleKey);
    res.status(401).json({ error: 'Invalid admin credentials.', code: 'ADMIN_AUTH_FAILED' });
    return;
  }
  failedLoginAttempts.delete(throttleKey);

  const token = await createSession(found.user.uid, 'admin');
  setSessionCookie(req, res, token, 'admin');
  res.json({
    success: true,
    user: resolveUserWithEffectiveLimits(found.user),
    token,
    expiresInMs: ADMIN_SESSION_TTL_MS,
  });
});

app.get('/api/admin/auth/me', requireAdminAuth, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  res.json({
    user: resolveUserWithEffectiveLimits(req.authUser!),
    sessionExpiresAt: req.authExpiresAt,
  });
});

app.post('/api/admin/auth/logout', async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    await revokeSessionToken(authHeader.slice('Bearer '.length).trim());
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[ADMIN_SESSION_COOKIE_NAME]) {
    await revokeSessionToken(cookies[ADMIN_SESSION_COOKIE_NAME]);
  }
  clearSessionCookie(req, res, 'admin');
  res.json({ success: true });
});

/* ----------------------------------------------------
   MOBILE MONEY & CRYPTO PAYMENTS (MOMO, OM, ETC.)
---------------------------------------------------- */
// Numbers the player is told to send money to (only fully configured, enabled ones)
app.get('/api/payments/collection-accounts', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
  await syncCollectionAccounts();
  res.json({
    accounts: MANUAL_DEPOSIT_METHODS.map(m => activeCollectionAccount(m)).filter(Boolean),
  });
});

// The player's own recent deposit requests and their review status
app.get('/api/payments/my-deposits', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  res.json({ deposits: await loadUserDeposits(req.authUser!.uid) });
});

const DepositSchema = z.object({
  method: z.enum(['momo', 'om'], { message: 'Choose MTN MoMo or Orange Money.' }),
  amountCents: z.number().int().positive('Deposit amount must be positive'),
  currency: z.string().optional(), // ignored: deposits are always in the account currency
  transactionRef: z.string().min(1, 'Enter the transaction ID from your confirmation message.').max(80),
  senderPhone: z.string().min(6, 'Enter the phone number you sent the money from.').max(30),
});

// Manual deposit: credited at once (playable), withdrawals locked until an admin reviews it
app.post('/api/payments/deposit', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await Promise.all([syncPaymentLimitsWithKv(true), syncCollectionAccounts(true)]);
  const result = DepositSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: zodErrorMessage(result.error, 'Invalid deposit parameters') });
    return;
  }

  // Fresh copy: the pending flag must not come from a stale cache
  const user = (await loadUserById(req.authUser!.uid)) || req.authUser!;
  const userId = user.uid;
  const { method, amountCents, senderPhone } = result.data;
  const currency = userCurrency(user);
  const cfg = currencyConfig(currency);

  if (user.selfExcludedUntil && new Date(user.selfExcludedUntil).getTime() > Date.now()) {
    res.status(403).json({
      error: `Deposits are paused during your self-exclusion period (until ${new Date(user.selfExcludedUntil).toUTCString()}).`,
    });
    return;
  }
  if (user.pendingDepositId) {
    res.status(409).json({
      error: 'You already have a deposit waiting for approval. You can make another one once it has been reviewed.',
    });
    return;
  }

  const account = activeCollectionAccount(method);
  if (!account) {
    res.status(400).json({ error: `${DEPOSIT_METHOD_LABEL[method]} deposits are not available right now.` });
    return;
  }

  if (amountCents < cfg.minDeposit || amountCents > cfg.maxDeposit) {
    res.status(400).json({
      error: `Deposits must be between ${formatMoney(cfg.minDeposit, currency)} and ${formatMoney(cfg.maxDeposit, currency)}.`,
    });
    return;
  }

  const effectiveLimits = resolveUserWithEffectiveLimits(user);
  const maxDailyDeposit = effectiveLimits.dailyDepositLimit ?? globalLimitsFor(currency).deposit;
  const { depositedTodayCents } = await getTodayTransferTotals(userId, currency);
  if (depositedTodayCents + amountCents > maxDailyDeposit) {
    const remainingCents = Math.max(0, maxDailyDeposit - depositedTodayCents);
    res.status(400).json({
      error: `Deposit exceeds the daily deposit limit of ${formatMoney(maxDailyDeposit, currency)}/day (${formatMoney(remainingCents, currency)} remaining today).`,
    });
    return;
  }

  const transactionRef = normalizeTransactionRef(result.data.transactionRef);
  if (!/^[A-Z0-9._:/-]{4,60}$/.test(transactionRef)) {
    res.status(400).json({
      error: 'That transaction ID does not look right. Copy it exactly as it appears in your confirmation message.',
    });
    return;
  }

  const depositId = `dep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  if (!(await claimTransactionRef(method, transactionRef, depositId))) {
    res.status(409).json({ error: 'This transaction ID has already been used for a deposit.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const deposit: DepositRequest = {
    id: depositId,
    userId,
    userEmail: user.email,
    userDisplayName: user.displayName,
    method,
    currency,
    claimedAmount: amountCents,
    transactionRef,
    senderPhone: senderPhone.trim(),
    collectionNumber: account.number,
    collectionName: account.accountName,
    status: 'pending',
    createdAt: nowIso,
  };

  // Credit now so the player can play; the pending flag locks withdrawals
  user.balance += amountCents;
  user.pendingDepositId = depositId;
  user.updatedAt = nowIso;
  await saveUserRecord(user);
  await saveDepositRequest(deposit);
  if (HAS_KV) {
    await kvCmd('LPUSH', `aviator:user_deposits:${userId}`, depositId);
    await kvCmd('LTRIM', `aviator:user_deposits:${userId}`, 0, 49);
  }

  await appendLedgerEntry({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'deposit',
    amount: amountCents,
    balanceAfter: user.balance,
    refId: depositId,
    isDemo: false,
    currency,
    createdAt: nowIso,
  });

  res.json({
    success: true,
    deposit,
    newBalance: user.balance,
    user: resolveUserWithEffectiveLimits(user),
    message: `${formatMoney(amountCents, currency)} added to your balance, pending approval. You can play with it now; withdrawals unlock once an admin confirms the payment.`,
  });
});

/* ---------- Admin: receiving numbers & deposit review ---------- */

const CollectionAccountsSchema = z.object({
  accounts: z
    .array(
      z.object({
        method: z.enum(['momo', 'om']),
        number: z.string().max(30),
        accountName: z.string().max(60),
        enabled: z.boolean(),
      })
    )
    .max(2),
});

app.post('/api/admin/collection-accounts', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = CollectionAccountsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error, 'Invalid receiving accounts.') });
    return;
  }
  for (const a of parsed.data.accounts) {
    if (a.enabled && (a.number.trim().length < 6 || a.accountName.trim().length < 2)) {
      res.status(400).json({
        error: `Enter a phone number and account name for ${DEPOSIT_METHOD_LABEL[a.method]} before enabling it.`,
      });
      return;
    }
  }
  collectionAccounts = sanitizeCollectionAccounts(parsed.data.accounts);
  if (HAS_KV) {
    await kvSetJson('aviator:admin:collection_accounts', collectionAccounts);
    collectionAccountsSyncedAt = Date.now();
  } else {
    persistLocalStore();
  }
  res.json({ success: true, collectionAccounts, message: 'Receiving numbers saved.' });
});

const DepositReviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  /** Amount actually received, in the deposit's currency (approve only; defaults to the claimed amount) */
  approvedAmount: z.number().int().positive('Approved amount must be above zero. Use Reject instead.').optional(),
  note: z.string().max(200).optional(),
});

app.post('/api/admin/deposits/:id/review', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = DepositReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error, 'Invalid review.') });
    return;
  }
  const depositId = String(req.params.id);
  if (!(await acquireDepositReviewLock(depositId))) {
    res.status(409).json({ error: 'This deposit is already being reviewed.' });
    return;
  }
  try {
    const deposit = await loadDepositRequest(depositId);
    if (!deposit) {
      res.status(404).json({ error: 'Deposit not found.' });
      return;
    }
    if (deposit.status !== 'pending') {
      res.status(409).json({ error: `This deposit was already ${deposit.status}.` });
      return;
    }
    const player = await loadUserById(deposit.userId);
    if (!player) {
      res.status(404).json({ error: 'Player account not found.' });
      return;
    }

    const { action, note } = parsed.data;
    const approvedAmount = action === 'approve' ? parsed.data.approvedAmount ?? deposit.claimedAmount : 0;
    if (approvedAmount > currencyConfig(deposit.currency).maxDeposit) {
      res.status(400).json({ error: 'Approved amount is above the maximum deposit.' });
      return;
    }

    // Difference rule: move the balance by (approved - claimed), never below zero
    const correction = approvedAmount - deposit.claimedAmount;
    const before = player.balance;
    const after = Math.max(0, before + correction);
    const applied = after - before;
    const nowIso = new Date().toISOString();

    player.balance = after;
    if (player.pendingDepositId === deposit.id) player.pendingDepositId = null;
    player.updatedAt = nowIso;
    await saveUserRecord(player);

    if (correction !== 0) {
      await appendLedgerEntry({
        id: `led_${crypto.randomUUID()}`,
        userId: player.uid,
        type: 'adjustment',
        amount: applied,
        balanceAfter: player.balance,
        refId: `depadj_${deposit.id}`,
        isDemo: false,
        currency: deposit.currency,
        depositCorrection: correction,
        createdAt: nowIso,
      });
    }

    const adminEmail = req.authUser?.email || 'admin';
    const reviewed: DepositRequest = {
      ...deposit,
      status: action === 'approve' ? 'approved' : 'rejected',
      approvedAmount,
      balanceAdjustment: applied,
      reviewedBy: adminEmail,
      reviewedAt: nowIso,
      ...(note?.trim() ? { reviewNote: note.trim() } : {}),
    };
    await saveDepositRequest(reviewed);
    if (HAS_KV) {
      await kvCmd('LPUSH', 'aviator:deposits:recent', deposit.id);
      await kvCmd('LTRIM', 'aviator:deposits:recent', 0, 199);
    }

    const fmt = (n: number) => formatMoney(n, deposit.currency);
    const outcome =
      action === 'reject'
        ? `Rejected ${fmt(deposit.claimedAmount)} from ${player.email}.`
        : correction === 0
        ? `Approved ${fmt(approvedAmount)} for ${player.email}.`
        : `Approved ${fmt(approvedAmount)} for ${player.email} (claimed ${fmt(deposit.claimedAmount)}).`;
    const balanceNote =
      applied !== correction
        ? ` Balance went from ${fmt(before)} to ${fmt(after)}: the player had already spent part of it.`
        : correction !== 0
        ? ` Balance ${correction > 0 ? 'raised' : 'lowered'} by ${fmt(Math.abs(correction))} to ${fmt(after)}.`
        : '';
    res.json({ success: true, deposit: reviewed, message: outcome + balanceNote });
  } finally {
    await releaseDepositReviewLock(depositId);
  }
});

// The player's withdrawals plus the rules that apply to their next one
app.get('/api/payments/my-withdrawals', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await syncWithdrawalSettings();
  const user = req.authUser!;
  const currency = userCurrency(user);
  const lastDeposit = await lastConfirmedDepositAmount(user.uid, currency);
  res.json({
    withdrawals: await loadUserWithdrawals(user.uid),
    rules: {
      currency,
      lastDepositAmount: lastDeposit,
      minimumWithdrawal: minimumWithdrawal(currency, lastDeposit),
      processingTime: withdrawalSettings.processingTime,
    },
  });
});

const WithdrawSchema = z.object({
  method: z.enum(['momo', 'om'], { message: 'Choose MTN MoMo or Orange Money.' }),
  amountCents: z.number().int().positive('Withdrawal amount must be positive'),
  currency: z.string().optional(), // ignored: withdrawals are always in the account currency
  phoneNumber: z.string().trim().min(6, 'Enter the mobile money number to send to.').max(30),
  accountName: z.string().trim().min(2, 'Enter the name registered on that mobile money account.').max(60),
});

// Withdrawal request: amount leaves the wallet now and waits in transit for an admin
app.post('/api/payments/withdraw', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await Promise.all([syncPaymentLimitsWithKv(true), syncWithdrawalSettings(true)]);
  const result = WithdrawSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: zodErrorMessage(result.error, 'Invalid withdrawal parameters') });
    return;
  }

  // Fresh copy so balance and pending flags are current
  const user = (await loadUserById(req.authUser!.uid)) || req.authUser!;
  const userId = user.uid;
  const { method, amountCents, phoneNumber, accountName } = result.data;
  const currency = userCurrency(user);
  const fmt = (n: number) => formatMoney(n, currency);

  if (user.pendingDepositId) {
    res.status(403).json({
      error: 'Withdrawals are locked until your pending deposit has been approved by an admin.',
    });
    return;
  }
  if (user.pendingWithdrawalId) {
    res.status(409).json({
      error: 'You already have a withdrawal in transit. You can request another one once it has been completed.',
    });
    return;
  }

  // Rule: each withdrawal must be at least twice the last confirmed deposit
  const lastDeposit = await lastConfirmedDepositAmount(userId, currency);
  const minimum = minimumWithdrawal(currency, lastDeposit);
  if (user.balance < minimum) {
    res.status(400).json({
      error:
        lastDeposit > 0 && minimum === 2 * lastDeposit
          ? `You need at least ${fmt(minimum)} in your wallet to withdraw (twice your last deposit of ${fmt(lastDeposit)}). Your balance is ${fmt(user.balance)}.`
          : `Your balance (${fmt(user.balance)}) is below the minimum withdrawal of ${fmt(minimum)}.`,
    });
    return;
  }
  if (amountCents < minimum) {
    res.status(400).json({
      error:
        lastDeposit > 0 && minimum === 2 * lastDeposit
          ? `Minimum withdrawal is ${fmt(minimum)}: twice your last deposit of ${fmt(lastDeposit)}.`
          : `Minimum withdrawal is ${fmt(minimum)}.`,
    });
    return;
  }
  if (user.balance < amountCents) {
    res.status(400).json({
      error: `Insufficient balance. You have ${fmt(user.balance)}, requested ${fmt(amountCents)}.`,
    });
    return;
  }

  const effectiveLimits = resolveUserWithEffectiveLimits(user);
  const maxDailyWithdraw = effectiveLimits.dailyWithdrawLimit ?? globalLimitsFor(currency).withdraw;
  const { withdrawnTodayCents } = await getTodayTransferTotals(userId, currency);
  if (withdrawnTodayCents + amountCents > maxDailyWithdraw) {
    const remainingCents = Math.max(0, maxDailyWithdraw - withdrawnTodayCents);
    res.status(400).json({
      error: `Withdrawal exceeds the daily withdrawal limit of ${fmt(maxDailyWithdraw)}/day (${fmt(remainingCents)} remaining today).`,
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const withdrawalId = `wdr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const withdrawal: WithdrawalRequest = {
    id: withdrawalId,
    userId,
    userEmail: user.email,
    userDisplayName: user.displayName,
    method,
    currency,
    amount: amountCents,
    phone: phoneNumber,
    accountName,
    lastDepositAmount: lastDeposit,
    status: 'pending',
    createdAt: nowIso,
  };

  // Move the money out of the wallet into transit: it can no longer be bet
  user.balance -= amountCents;
  user.pendingWithdrawalId = withdrawalId;
  user.inTransitAmount = amountCents;
  user.updatedAt = nowIso;
  await saveUserRecord(user);
  await saveWithdrawalRequest(withdrawal);
  if (HAS_KV) {
    await kvCmd('LPUSH', `aviator:user_withdrawals:${userId}`, withdrawalId);
    await kvCmd('LTRIM', `aviator:user_withdrawals:${userId}`, 0, 49);
  }

  await appendLedgerEntry({
    id: `led_${crypto.randomUUID()}`,
    userId,
    type: 'withdrawal',
    amount: -amountCents,
    balanceAfter: user.balance,
    refId: withdrawalId,
    isDemo: false,
    currency,
    createdAt: nowIso,
  });

  res.json({
    success: true,
    withdrawal,
    newBalance: user.balance,
    user: resolveUserWithEffectiveLimits(user),
    message: `Withdrawal of ${fmt(amountCents)} to ${DEPOSIT_METHOD_LABEL[method]} ${phoneNumber} (${accountName}) is on its way. You should receive it ${withdrawalSettings.processingTime}. If it cannot be sent, the money returns to your wallet.`,
  });
});

/* ---------- Admin: withdrawal payouts ---------- */

const WithdrawalSettingsSchema = z.object({
  processingTime: z.string().trim().min(3, 'Describe how long payouts take, e.g. "within 24 hours".').max(80),
});

app.post('/api/admin/withdrawal-settings', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = WithdrawalSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error, 'Invalid settings.') });
    return;
  }
  withdrawalSettings = { processingTime: parsed.data.processingTime };
  if (HAS_KV) {
    await kvSetJson('aviator:admin:withdrawal_settings', withdrawalSettings);
    withdrawalSettingsSyncedAt = Date.now();
  } else {
    persistLocalStore();
  }
  res.json({ success: true, withdrawalSettings, message: `Players will be told: "You should receive it ${withdrawalSettings.processingTime}."` });
});

const WithdrawalReviewSchema = z.object({
  action: z.enum(['paid', 'reject']),
  /** Transaction ID of the transfer the admin sent (required when marking paid) */
  payoutRef: z.string().trim().max(80).optional(),
  note: z.string().max(200).optional(),
});

app.post('/api/admin/withdrawals/:id/review', requireAdminAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = WithdrawalReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: zodErrorMessage(parsed.error, 'Invalid review.') });
    return;
  }
  const { action, note } = parsed.data;
  const payoutRef = parsed.data.payoutRef ? normalizeTransactionRef(parsed.data.payoutRef) : '';
  if (action === 'paid' && payoutRef.length < 4) {
    res.status(400).json({ error: 'Enter the transaction ID of the transfer you sent.' });
    return;
  }

  const withdrawalId = String(req.params.id);
  const lockId = `wd:${withdrawalId}`;
  if (!(await acquireDepositReviewLock(lockId))) {
    res.status(409).json({ error: 'This withdrawal is already being processed.' });
    return;
  }
  try {
    const w = await loadWithdrawalRequest(withdrawalId);
    if (!w) {
      res.status(404).json({ error: 'Withdrawal not found.' });
      return;
    }
    if (w.status !== 'pending') {
      res.status(409).json({ error: `This withdrawal was already ${w.status === 'paid' ? 'marked paid' : 'rejected'}.` });
      return;
    }
    const player = await loadUserById(w.userId);
    if (!player) {
      res.status(404).json({ error: 'Player account not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const fmt = (n: number) => formatMoney(n, w.currency);
    if (player.pendingWithdrawalId === w.id) {
      player.pendingWithdrawalId = null;
      player.inTransitAmount = 0;
    }
    if (action === 'reject') {
      // Send the money back to the wallet
      player.balance += w.amount;
    }
    player.updatedAt = nowIso;
    await saveUserRecord(player);

    if (action === 'reject') {
      await appendLedgerEntry({
        id: `led_${crypto.randomUUID()}`,
        userId: player.uid,
        type: 'adjustment', // not 'refund': refunds count as bet refunds in the daily loss limit
        amount: w.amount,
        balanceAfter: player.balance,
        refId: `wdrev_${w.id}`,
        isDemo: false,
        currency: w.currency,
        withdrawalReversal: w.amount,
        createdAt: nowIso,
      });
    }

    const reviewed: WithdrawalRequest = {
      ...w,
      status: action === 'paid' ? 'paid' : 'rejected',
      ...(action === 'paid' ? { payoutRef } : {}),
      reviewedBy: req.authUser?.email || 'admin',
      reviewedAt: nowIso,
      ...(note?.trim() ? { reviewNote: note.trim() } : {}),
    };
    await saveWithdrawalRequest(reviewed);
    if (HAS_KV) {
      await kvCmd('LPUSH', 'aviator:withdrawals:recent', w.id);
      await kvCmd('LTRIM', 'aviator:withdrawals:recent', 0, 199);
    }

    res.json({
      success: true,
      withdrawal: reviewed,
      message:
        action === 'paid'
          ? `Recorded: ${fmt(w.amount)} paid to ${player.email} via ${DEPOSIT_METHOD_LABEL[w.method]} (ref ${payoutRef}).`
          : `Rejected: ${fmt(w.amount)} returned to ${player.email}'s wallet (balance ${fmt(player.balance)}).`,
    });
  } finally {
    await releaseDepositReviewLock(lockId);
  }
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
