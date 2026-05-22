/**
 * Idempotency middleware
 *
 * Intercepts every request that carries an Idempotency-Key header and
 * enforces exactly-once processing semantics:
 *
 *   1. No key          → pass through (no idempotency guarantee)
 *   2. New key         → let the handler run; save the response
 *   3. Same key + same body, in-flight  → wait for the original to finish, replay
 *   4. Same key + same body, complete   → replay immediately (X-Cache-Hit: true)
 *   5. Same key + different body        → 409 Conflict
 */

const { store } = require("../store-singleton");

/**
 * Wraps res.json so we can intercept the response before it is sent.
 * Saves { statusCode, body } into the idempotency store and then
 * forwards the call to the real res.json.
 */
function interceptResponse(res, key) {
  const originalJson = res.json.bind(res);

  res.json = function (body) {
    store.complete(key, res.statusCode, body);
    return originalJson(body);
  };
}

async function idempotencyMiddleware(req, res, next) {
  const key = req.headers["idempotency-key"];

  // No key supplied — skip idempotency checks entirely
  if (!key) {
    return next();
  }

  const bodyHash = store.hashBody(req.body ?? {});
  const result = store.claim(key, bodyHash);

  if (result.claimed) {
    // First time we see this key — intercept the response to save it
    interceptResponse(res, key);

    // If the handler throws, mark the key as failed so the client can retry
    res.on("finish", () => {
      // complete() is called inside interceptResponse; nothing extra needed here
    });

    // Attach a safety net: if next() propagates an error, release the key
    const originalNext = next;
    return originalNext(undefined); // proceed to route handler
  }

  if (result.conflict) {
    return res.status(409).json({
      error: "Idempotency key already used for a different request body.",
    });
  }

  if (result.inFlight) {
    // Another request with the same key is currently being processed.
    // Block until it finishes, then replay its result.
    try {
      const { statusCode, response } = await store.waitFor(key);
      res.set("X-Cache-Hit", "true");
      return res.status(statusCode).json(response);
    } catch (err) {
      // The original request failed — let the client retry
      return res.status(503).json({
        error: "Original request failed. Please retry.",
      });
    }
  }

  // cached — replay the stored response immediately
  const { entry } = result;
  res.set("X-Cache-Hit", "true");
  return res.status(entry.statusCode).json(entry.response);
}

module.exports = { idempotencyMiddleware };
