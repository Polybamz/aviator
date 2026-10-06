/**
 * Aviator Crash Game - Provably Fair Engine
 *
 * Implements deterministic crash point generation based on HMAC-SHA256 hash chain:
 * - Multiplier growth function: m(t) = 1.00 * e^(GROWTH_RATE * t)
 * - Elapsed crash time: t_crash = ln(crashPoint) / GROWTH_RATE
 * - Provably fair formula:
 *     hash = HMAC_SHA256(serverSeed, nonce.toString())
 *     r = first 52 bits / 2^52 (uniform in [0, 1))
 *     If r < houseEdge -> 1.00x (instant crash)
 *     Else -> floor(100 * (1 - houseEdge) / (1 - r)) / 100
 */

export const GAME_CONFIG = {
  GROWTH_RATE: 0.06, // m(t) = 1.00 * e^(0.06 * t)
  DEFAULT_HOUSE_EDGE: 0.03, // 3%
  BETTING_DURATION_MS: 8000, // 8 seconds betting window
  COOLDOWN_MS: 3000, // 3 seconds after crash before next round opens
  MIN_BET_CENTS: 10, // $0.10
  MAX_BET_CENTS: 50000, // $500.00
  MAX_PAYOUT_CENTS: 1000000, // $10,000.00 max profit per bet
  INITIAL_DEMO_BALANCE_CENTS: 100000, // $1,000.00 in demo credits
  TOP_UP_DEMO_AMOUNT_CENTS: 100000, // $1,000.00 top-up
  RATE_LIMIT_BET_MS: 500, // min interval between bets per user
};

/**
 * Calculates current multiplier at elapsed time t (seconds)
 */
export function getMultiplierAtTime(elapsedSeconds: number, growthRate: number = GAME_CONFIG.GROWTH_RATE): number {
  if (elapsedSeconds <= 0) return 1.0;
  const raw = 1.0 * Math.exp(growthRate * elapsedSeconds);
  return Math.max(1.0, Math.floor(raw * 100) / 100);
}

/**
 * Calculates flight duration in seconds from crash point
 */
export function getFlightDurationSeconds(crashPoint: number, growthRate: number = GAME_CONFIG.GROWTH_RATE): number {
  if (crashPoint <= 1.0) return 0.0;
  return Math.log(crashPoint) / growthRate;
}

/**
 * Generates SHA-256 hash using Web Crypto or Node Crypto
 */
export async function sha256Hex(message: string): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    const encoder = new TextEncoder();
    const data = encoder.encode(message);
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback / Node environment
  const crypto = await import('node:crypto');
  return crypto.createHash('sha256').update(message).digest('hex');
}

/**
 * Computes HMAC-SHA256 hex string
 */
export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    const encoder = new TextEncoder();
    const keyData = encoder.encode(key);
    const msgData = encoder.encode(message);
    const cryptoKey = await window.crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await window.crypto.subtle.sign('HMAC', cryptoKey, msgData);
    const sigArray = Array.from(new Uint8Array(signature));
    return sigArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Node environment
  const crypto = await import('node:crypto');
  return crypto.createHmac('sha256', key).update(message).digest('hex');
}

/**
 * Synchronous HMAC-SHA256 for Node.js server engine
 */
export function hmacSha256Node(key: string, message: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('crypto');
  return crypto.createHmac('sha256', key).update(message).digest('hex');
}

export function sha256Node(message: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(message).digest('hex');
}

/**
 * Derives the crash point multiplier from a given HMAC-SHA256 hash and house edge
 */
export function deriveCrashPointFromHash(hmacHash: string, houseEdge: number = GAME_CONFIG.DEFAULT_HOUSE_EDGE): number {
  // Take first 13 hex characters = 52 bits of precision
  const hexSubstring = hmacHash.slice(0, 13);
  const intVal = parseInt(hexSubstring, 16);
  const maxVal = Math.pow(2, 52);
  const r = intVal / maxVal;

  // Instant crash (1.00x) with probability equal to houseEdge (e.g. 3%)
  if (r < houseEdge) {
    return 1.0;
  }

  // Standard crash game distribution
  const multiplier = Math.floor((100 * (1 - houseEdge)) / (1 - r)) / 100;
  return Math.max(1.0, multiplier);
}

/**
 * Verifies or computes the crash point given a server seed, nonce, and house edge
 */
export async function calculateCrashPoint(
  serverSeed: string,
  nonce: number,
  houseEdge: number = GAME_CONFIG.DEFAULT_HOUSE_EDGE
): Promise<{
  crashPoint: number;
  hmacHash: string;
  seedHash: string;
  flightDurationSeconds: number;
}> {
  const seedHash = await sha256Hex(serverSeed);
  const hmacHash = await hmacSha256Hex(serverSeed, nonce.toString());
  const crashPoint = deriveCrashPointFromHash(hmacHash, houseEdge);
  const flightDurationSeconds = getFlightDurationSeconds(crashPoint);

  return {
    crashPoint,
    hmacHash,
    seedHash,
    flightDurationSeconds,
  };
}
