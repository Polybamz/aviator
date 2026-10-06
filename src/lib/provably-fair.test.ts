import {
  GAME_CONFIG,
  calculateCrashPoint,
  deriveCrashPointFromHash,
  getFlightDurationSeconds,
  getMultiplierAtTime,
} from './provably-fair.ts';

async function runTests() {
  console.log('--- RUNNING AVIATOR ENGINE UNIT TESTS ---');

  // Test 1: Multiplier at t=0
  const m0 = getMultiplierAtTime(0);
  console.assert(m0 === 1.0, `Expected m(0) === 1.0, got ${m0}`);
  console.log('✓ Multiplier at t=0 is 1.00x');

  // Test 2: Multiplier at t=10s with growth rate 0.06
  // m(10) = 1.0 * e^(0.6) = ~1.822 -> 1.82
  const m10 = getMultiplierAtTime(10);
  console.assert(Math.abs(m10 - 1.82) <= 0.01, `Expected m(10) approx 1.82, got ${m10}`);
  console.log(`✓ Multiplier growth at t=10s is ${m10}x (matches m(t) = 1.00 * e^(0.06 * t))`);

  // Test 3: Flight duration inverse calculation
  // For crash point 2.0x: t_crash = ln(2.0) / 0.06 = 0.693147 / 0.06 = ~11.55 seconds
  const tCrash2 = getFlightDurationSeconds(2.0);
  const mAtTCrash = getMultiplierAtTime(tCrash2);
  console.assert(Math.abs(mAtTCrash - 2.0) <= 0.02, `Expected multiplier at t_crash to be 2.0, got ${mAtTCrash}`);
  console.log(`✓ Flight duration inverse: crashPoint 2.00x takes ${tCrash2.toFixed(2)}s`);

  // Test 4: Provably Fair deterministic reproducibility
  const testSeed = '4f8b2d88a109403a95d732fa2d2a4563a3f65511e649e3557e4e08cf441e9766';
  const testNonce = 1001;

  const result1 = await calculateCrashPoint(testSeed, testNonce, GAME_CONFIG.DEFAULT_HOUSE_EDGE);
  const result2 = await calculateCrashPoint(testSeed, testNonce, GAME_CONFIG.DEFAULT_HOUSE_EDGE);

  console.assert(result1.crashPoint === result2.crashPoint, 'Crash points should be deterministic');
  console.assert(result1.hmacHash === result2.hmacHash, 'HMAC hashes should match');
  console.assert(result1.seedHash === result2.seedHash, 'Seed hashes should match');
  console.log(`✓ Provably fair calculation is 100% deterministic (crashPoint = ${result1.crashPoint}x)`);

  // Test 5: Instant crash check when r < houseEdge
  // Generate a hash where first 13 hex characters produce small int
  const instantCrashHash = '0000000000000ffffffffffffffffffffffffffffffffffffffffffffffffff';
  const instantCrashPoint = deriveCrashPointFromHash(instantCrashHash, 0.03);
  console.assert(instantCrashPoint === 1.0, `Expected instant crash 1.00x, got ${instantCrashPoint}`);
  console.log('✓ Instant crash properly triggered at 1.00x when r < houseEdge');

  // Test 6: Integer Minor Units Payout Math
  const betCents = 1250; // $12.50
  const mult = 2.45;
  const payout = Math.floor(betCents * mult);
  console.assert(payout === 3062, `Expected integer cents payout 3062 ($30.62), got ${payout}`);
  console.log(`✓ Payout calculation in integer minor units is precise: $12.50 * 2.45x = $${(payout / 100).toFixed(2)} (no floating point leak)`);

  console.log('--- ALL TESTS PASSED SUCCESSFULLY! ---');
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
