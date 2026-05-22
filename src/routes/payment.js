/**
 * Payment route
 *
 * POST /process-payment
 *
 * Headers:
 *   Idempotency-Key: <unique string>   (required)
 *
 * Body:
 *   { "amount": <number>, "currency": "<string>" }
 *
 * Simulates a 2-second payment processing delay, then returns a success response.
 */

const { Router } = require("express");
const { v4: uuidv4 } = require("uuid");
const { store } = require("../store-singleton");

const router = Router();

/** Simulate async payment processing (e.g. calling a card network). */
function simulatePaymentProcessing(amount, currency) {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({
        transactionId: uuidv4(),
        status: "success",
        message: `Charged ${amount} ${currency}`,
        processedAt: new Date().toISOString(),
      });
    }, 2000);
  });
}

router.post("/process-payment", async (req, res, next) => {
  const { amount, currency } = req.body ?? {};

  // ── Input validation ───────────────────────────────────────────────────────
  if (amount === undefined || amount === null) {
    return res.status(400).json({ error: "Missing required field: amount" });
  }
  if (typeof amount !== "number" || amount <= 0) {
    return res
      .status(400)
      .json({ error: "Field 'amount' must be a positive number" });
  }
  if (!currency || typeof currency !== "string") {
    return res
      .status(400)
      .json({ error: "Missing or invalid required field: currency" });
  }

  const idempotencyKey = req.headers["idempotency-key"];
  if (!idempotencyKey) {
    return res
      .status(400)
      .json({ error: "Missing required header: Idempotency-Key" });
  }

  // ── Process payment ────────────────────────────────────────────────────────
  try {
    const result = await simulatePaymentProcessing(amount, currency);

    // 201 Created for a new, successfully processed payment
    return res.status(201).json(result);
  } catch (err) {
    // Release the idempotency key so the client can safely retry
    store.fail(idempotencyKey, err);
    return next(err);
  }
});

module.exports = router;
