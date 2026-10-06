# Aviator Crash - Production Provably Fair Crash Game

A production-grade Aviator-style real-time crash game built with TypeScript, Tailwind CSS, Express full-stack server-authoritative engine, and Firebase Firestore/Auth blueprint.

## 🚀 Architectural Overview

### 1. Zero-Trust Server-Authoritative Design
The client is never trusted. All game state transitions, crash calculations, wallet mutations, and payouts run exclusively on the server:
- **Crash Point derivation**: Hidden server-side in `roundSecrets` until the round concludes.
- **Timing authority**: Multiplier $m(t) = 1.00 \times e^{0.06 \times t}$ is calculated on server timestamp offsets.
- **Cashout Settlement**: Atomic server transaction checking $t < t_{\text{crash}}$. If the server receives cashout at or after crash time, the bet is settled as lost.
- **Append-Only Financial Ledger**: Balances are never modified directly. Every credit or debit records an immutable `ledger` entry with idempotency keys and minor unit integer math (cents).

### 2. Provably Fair Cryptographic Algorithm
- **Hash Chain / Server Seed**: Each round generates a 256-bit cryptographic seed. The public `seedHash = SHA256(serverSeed)` is published before the betting window opens.
- **HMAC-SHA256 Derivation**:
  $$\text{hash} = \text{HMAC-SHA256}(\text{serverSeed}, \text{nonce})$$
  $$r = \frac{\text{int}(\text{hash}[0..13])}{2^{52}} \in [0, 1)$$
  $$\text{crashPoint} = \begin{cases} 1.00 & \text{if } r < \text{houseEdge} (3\%) \\ \lfloor \frac{100 \times (1 - \text{houseEdge})}{1 - r} \rfloor / 100 & \text{otherwise} \end{cases}$$
- **Public In-Browser Verification**: Players can open the "Verify Fair" dialog or paste past round seeds to cryptographically reproduce the exact crash point using Web Crypto API.

### 3. Play-Money & Crypto Payment Architecture
- **Flag Controlled**: `REAL_MONEY_ENABLED=false` is enforced by default.
- **Demo Mode**: New players receive 1,000 demo credits ($1,000.00 in minor units). A rate-limited top-up button is provided.
- **Crypto Integration**: Scaffolded for NOWPayments (USDT TRC20/BEP20, BTC, ETH) with HMAC IPN signature verification and KYC verification safeguards.

### 4. Dual Betting Panels
- Two simultaneous bet panels per player (Panel 1 and Panel 2).
- Quick amount adjustments ($1, $2, $5, $10, 1/2, 2x, Min, Max).
- Auto-Cashout multiplier threshold.
- Auto-Bet automated placement for subsequent rounds.

### 5. Responsible Gaming & Compliance
- 18+ Age verification gate with date of birth.
- Daily deposit and loss limits.
- Self-exclusion cooling-off period (24 hours, 7 days, 30 days) enforced server-side.
- Operator / Admin dashboard for GGR telemetry, round secrets audit, and ledger inspection.

---

## 🛠️ Testing & Verification

Run the provably fair and integer math test suite:
```bash
npm run test
```

Build the production application:
```bash
npm run build
```
