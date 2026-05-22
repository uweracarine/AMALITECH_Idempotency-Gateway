# FinSafe Idempotency Layer

A production-ready REST API that guarantees **exactly-once payment processing** for FinSafe Transactions Ltd. No matter how many times a client retries a request, the payment is charged exactly once.

---

## Architecture Diagram

The sequence below covers all four scenarios handled by the system.

```
Client                  Idempotency Middleware          Payment Handler        Store
  │                              │                             │                 │
  │── POST /process-payment ────►│                             │                 │
  │   Idempotency-Key: K1        │                             │                 │
  │   body: {amount:100}         │                             │                 │
  │                              │── claim(K1, hash) ─────────────────────────►│
  │                              │◄─ { claimed: true } ───────────────────────│
  │                              │                             │                 │
  │                              │── next() ──────────────────►│                │
  │                              │                             │── simulate() ──►│
  │                              │                             │   (2s delay)    │
  │                              │                             │◄── result ──────│
  │                              │                             │                 │
  │                              │◄── res.json(result) ────────│                │
  │                              │── complete(K1, 201, result) ────────────────►│
  │◄── 201 Created ─────────────│                             │                 │
  │    {transactionId, ...}      │                             │                 │
  │                              │                             │                 │
  │                                                                              │
  │  ── SCENARIO 2: Duplicate request (same key + same body) ──────────────── ─│
  │                              │                             │                 │
  │── POST /process-payment ────►│                             │                 │
  │   Idempotency-Key: K1        │── claim(K1, hash) ─────────────────────────►│
  │   body: {amount:100}         │◄─ { cached: true, entry } ─────────────────│
  │                              │                             │                 │
  │◄── 201 (X-Cache-Hit: true) ─│  (no handler called)        │                 │
  │    {same transactionId}      │                             │                 │
  │                              │                             │                 │
  │  ── SCENARIO 3: Conflict (same key, different body) ───────────────────── ─│
  │                              │                             │                 │
  │── POST /process-payment ────►│                             │                 │
  │   Idempotency-Key: K1        │── claim(K1, newHash) ──────────────────────►│
  │   body: {amount:500}         │◄─ { conflict: true } ──────────────────────│
  │                              │                             │                 │
  │◄── 409 Conflict ────────────│  (no handler called)        │                 │
  │                              │                             │                 │
  │  ── SCENARIO 4: In-flight race condition ──────────────────────────────── ─│
  │                              │                             │                 │
  │── POST (Request A) ─────────►│── claim(K2) ───────────────────────────────►│
  │                              │◄─ { claimed: true } ───────────────────────│
  │                              │── next() ──────────────────►│                │
  │── POST (Request B, same K2) ►│                             │  (processing)  │
  │                              │── claim(K2) ───────────────────────────────►│
  │                              │◄─ { inFlight: true } ──────────────────────│
  │                              │── waitFor(K2) ─────────────────────────────►│
  │                              │   (blocks)                  │                 │
  │                              │                             │◄── result ──────│
  │                              │── complete(K2, 201, result) ────────────────►│
  │◄── 201 (Request A) ─────────│                             │                 │
  │◄── 201 (X-Cache-Hit: true) ─│  (Request B unblocked)      │                 │
```

---

## Setup Instructions

### Prerequisites

- Node.js 18 or higher
- npm 9 or higher

### Install

```bash
git clone <your-fork-url>
cd finsafe-idempotency-layer
npm install
```

### Run the server

```bash
npm start
# Server starts on http://localhost:3000
```

To use a different port:

```bash
PORT=8080 npm start
```

### Run tests

```bash
npm test
```

---

## API Documentation

### `POST /process-payment`

Processes a payment. Idempotent when an `Idempotency-Key` header is supplied.

#### Request

| Part    | Key               | Type   | Required | Description                          |
|---------|-------------------|--------|----------|--------------------------------------|
| Header  | `Idempotency-Key` | string | Yes      | Unique key scoped to this operation  |
| Body    | `amount`          | number | Yes      | Positive payment amount              |
| Body    | `currency`        | string | Yes      | ISO 4217 currency code (e.g. `GHS`)  |

```http
POST /process-payment HTTP/1.1
Content-Type: application/json
Idempotency-Key: order-7f3a9c12-2025

{
  "amount": 100,
  "currency": "GHS"
}
```

#### Responses

| Status | Condition                                      | `X-Cache-Hit` |
|--------|------------------------------------------------|---------------|
| 201    | New payment processed successfully             | —             |
| 201    | Duplicate request — cached response replayed  | `true`        |
| 409    | Same key reused with a different request body  | —             |
| 400    | Missing or invalid fields / missing header     | —             |

**201 Created (new payment)**

```json
{
  "transactionId": "a1b2c3d4-...",
  "status": "success",
  "message": "Charged 100 GHS",
  "processedAt": "2025-06-01T10:00:00.000Z"
}
```

**409 Conflict**

```json
{
  "error": "Idempotency key already used for a different request body."
}
```

**400 Bad Request**

```json
{
  "error": "Missing required field: amount"
}
```

---

### `GET /health`

Returns the service health status.

```json
{ "status": "ok" }
```

---

## Design Decisions

### In-memory store (Map)

A native JavaScript `Map` is used as the idempotency store. This keeps the service dependency-free and easy to run locally. In production, this would be replaced with Redis (using `SET NX` + `EXPIRE`) or a database table with a unique index on the key column, to support horizontal scaling across multiple server instances.

### Body hashing for conflict detection

The request body is SHA-256 hashed (with keys sorted for determinism) before being stored. This means the raw body is never persisted — only its fingerprint — which reduces storage overhead and avoids accidentally logging sensitive payment data.

### Waiter queue for in-flight requests

When a duplicate request arrives while the original is still processing, it is added to a waiter queue on the store entry rather than being rejected or spawning a new process. Once the original completes, all waiters are resolved with the same result. This prevents both double-charging and spurious 409 errors under concurrent load.

### Error recovery

If the payment handler throws an error, the idempotency key is deleted from the store. This allows the client to safely retry with the same key, which is the correct behaviour — the payment was never completed, so the key should not be "consumed".

---

## Developer's Choice: TTL-Based Key Expiry

### What it does

Every idempotency key is stamped with a `createdAt` timestamp. Keys older than the configured TTL (default: **24 hours**) are treated as expired and removed from the store. A background timer runs every 10 minutes to purge stale entries.

The TTL is configurable via the `IDEMPOTENCY_TTL_MS` environment variable:

```bash
IDEMPOTENCY_TTL_MS=3600000 npm start   # 1-hour window
```

### Why this matters for a real Fintech

Without expiry, the store grows forever. More importantly, idempotency guarantees in real payment networks (Stripe, Adyen, Paystack) are always scoped to a time window — typically 24 hours. This is intentional:

1. **Storage hygiene** — unbounded key retention would eventually exhaust memory or disk.
2. **Regulatory alignment** — payment processors are required to reconcile transactions within defined windows. An idempotency key that lives forever could mask legitimate re-submissions days later.
3. **Operational safety** — if a client reuses a key by mistake after the window closes, the system processes it as a new payment and the discrepancy surfaces in reconciliation, rather than silently replaying a stale cached response.

The 24-hour default mirrors the window used by Stripe's idempotency implementation.

---

## Project Structure

```
├── src/
│   ├── app.js                    # Express app factory
│   ├── server.js                 # Entry point (binds port)
│   ├── store.js                  # IdempotencyStore class
│   ├── store-singleton.js        # Shared store instance + purge timer
│   ├── middleware/
│   │   ├── idempotency.js        # Core idempotency middleware
│   │   └── errorHandler.js       # Global error handler
│   └── routes/
│       └── payment.js            # POST /process-payment route
├── tests/
│   └── payment.test.js           # Integration tests (Jest + Supertest)
├── package.json
└── README.md
```
