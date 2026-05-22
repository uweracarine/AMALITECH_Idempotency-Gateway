/**
 * Integration tests for the FinSafe Idempotency Layer.
 *
 * Uses supertest to fire HTTP requests against the Express app
 * without binding a real port.
 *
 * The idempotency store is reset between test suites by re-requiring
 * the singleton with a fresh instance.
 */

const request = require("supertest");

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Returns a fresh app + store pair so each suite starts clean. */
function freshApp() {
  // Clear the module registry so each call gets a brand-new store singleton
  jest.resetModules();
  const { createApp } = require("../src/app");
  return createApp();
}

function uniqueKey() {
  return `test-key-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ── Test suites ───────────────────────────────────────────────────────────────

describe("Health check", () => {
  it("GET /health returns 200", async () => {
    const app = freshApp();
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("User Story 1 — Happy Path (first transaction)", () => {
  let app;
  beforeAll(() => {
    app = freshApp();
  });

  it("returns 201 with a success message for a valid payment", async () => {
    const res = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", uniqueKey())
      .send({ amount: 100, currency: "GHS" });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("success");
    expect(res.body.message).toBe("Charged 100 GHS");
    expect(res.body.transactionId).toBeDefined();
    expect(res.body.processedAt).toBeDefined();
  }, 10_000);

  it("returns 400 when Idempotency-Key header is missing", async () => {
    const res = await request(app)
      .post("/process-payment")
      .send({ amount: 100, currency: "GHS" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Idempotency-Key/i);
  });

  it("returns 400 when amount is missing", async () => {
    const res = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", uniqueKey())
      .send({ currency: "GHS" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/amount/i);
  });

  it("returns 400 when amount is negative", async () => {
    const res = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", uniqueKey())
      .send({ amount: -50, currency: "GHS" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/amount/i);
  });

  it("returns 400 when currency is missing", async () => {
    const res = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", uniqueKey())
      .send({ amount: 100 });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/currency/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("User Story 2 — Duplicate request (idempotency replay)", () => {
  let app;
  beforeAll(() => {
    app = freshApp();
  });

  it("returns the same response for a duplicate request without re-processing", async () => {
    const key = uniqueKey();
    const body = { amount: 250, currency: "GHS" };

    // First request — should take ~2 s
    const first = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send(body);

    expect(first.status).toBe(201);
    expect(first.headers["x-cache-hit"]).toBeUndefined();

    // Second request — should be instant (cached)
    const start = Date.now();
    const second = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send(body);
    const elapsed = Date.now() - start;

    expect(second.status).toBe(201);
    expect(second.headers["x-cache-hit"]).toBe("true");
    expect(second.body).toEqual(first.body); // exact same payload
    expect(elapsed).toBeLessThan(500); // no 2-second delay
  }, 15_000);
});

// ─────────────────────────────────────────────────────────────────────────────
describe("User Story 3 — Conflict (same key, different body)", () => {
  let app;
  beforeAll(() => {
    app = freshApp();
  });

  it("returns 409 when the same key is reused with a different body", async () => {
    const key = uniqueKey();

    // First request
    await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send({ amount: 100, currency: "GHS" });

    // Second request — same key, different amount
    const res = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send({ amount: 500, currency: "GHS" });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/different request body/i);
  }, 15_000);
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Bonus — In-flight race condition", () => {
  let app;
  beforeAll(() => {
    app = freshApp();
  });

  it("second concurrent request waits for the first and returns the same result", async () => {
    const key = uniqueKey();
    const body = { amount: 75, currency: "USD" };

    // Fire both requests simultaneously
    const [first, second] = await Promise.all([
      request(app)
        .post("/process-payment")
        .set("Idempotency-Key", key)
        .send(body),
      // Small delay so the second request arrives while the first is processing
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve(
              request(app)
                .post("/process-payment")
                .set("Idempotency-Key", key)
                .send(body)
            ),
          100
        )
      ).then((r) => r),
    ]);

    // Both should succeed
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    // The second should be a cache hit
    expect(second.headers["x-cache-hit"]).toBe("true");

    // Both should carry the same transaction ID (same logical payment)
    expect(second.body.transactionId).toBe(first.body.transactionId);
  }, 15_000);
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Developer's Choice — TTL expiry", () => {
  it("treats an expired key as a new request", async () => {
    jest.resetModules();

    // Override the TTL to 100 ms so we can test expiry quickly
    process.env.IDEMPOTENCY_TTL_MS = "100";
    const { createApp } = require("../src/app");
    const app = createApp();
    delete process.env.IDEMPOTENCY_TTL_MS;

    const key = uniqueKey();
    const body = { amount: 30, currency: "EUR" };

    // First request
    const first = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send(body);

    expect(first.status).toBe(201);

    // Wait for the TTL to expire
    await new Promise((r) => setTimeout(r, 200));

    // Second request after expiry — should be treated as a fresh payment
    const second = await request(app)
      .post("/process-payment")
      .set("Idempotency-Key", key)
      .send(body);

    expect(second.status).toBe(201);
    expect(second.headers["x-cache-hit"]).toBeUndefined(); // not a cache hit
    // A new transaction ID should have been generated
    expect(second.body.transactionId).not.toBe(first.body.transactionId);
  }, 15_000);
});
