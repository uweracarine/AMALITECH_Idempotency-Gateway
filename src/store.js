

const crypto = require("crypto");

const TTL_MS = parseInt(process.env.IDEMPOTENCY_TTL_MS ?? "86400000", 10); // default 24 h

class IdempotencyStore {
  constructor(ttlMs = TTL_MS) {
    this._store = new Map();
    this._ttlMs = ttlMs;
  }

 
  hashBody(body) {
    const normalised = JSON.stringify(
      Object.keys(body)
        .sort()
        .reduce((acc, k) => ({ ...acc, [k]: body[k] }), {})
    );
    return crypto.createHash("sha256").update(normalised).digest("hex");
  }

  _getValid(key) {
    const entry = this._store.get(key);
    if (!entry) return null;

    if (Date.now() - entry.createdAt > this._ttlMs) {
      // Expired — clean up and treat as non-existent
      this._store.delete(key);
      return null;
    }

    return entry;
  }

  
  claim(key, bodyHash) {
    const entry = this._getValid(key);

    if (!entry) {
      // Brand-new key — register it as "processing"
      this._store.set(key, {
        bodyHash,
        status: "processing",
        response: null,
        statusCode: null,
        createdAt: Date.now(),
        waiters: [],
      });
      return { claimed: true };
    }

    // Key exists — check body hash first (conflict beats everything)
    if (entry.bodyHash !== bodyHash) {
      return { claimed: false, conflict: true, entry };
    }

    if (entry.status === "processing") {
      return { claimed: false, inFlight: true, entry };
    }

    // status === "complete"
    return { claimed: false, cached: true, entry };
  }

  /**
   * Mark a key as complete and wake any waiters.
   */
  complete(key, statusCode, response) {
    const entry = this._store.get(key);
    if (!entry) return;

    entry.status = "complete";
    entry.statusCode = statusCode;
    entry.response = response;

    // Wake all in-flight waiters
    const waiters = entry.waiters.splice(0);
    for (const { resolve } of waiters) {
      resolve({ statusCode, response });
    }
  }

  
  fail(key, error) {
    const entry = this._store.get(key);
    if (!entry) return;

    const waiters = entry.waiters.splice(0);
    for (const { reject } of waiters) {
      reject(error);
    }

    this._store.delete(key);
  }

 
  waitFor(key) {
    return new Promise((resolve, reject) => {
      const entry = this._store.get(key);
      if (!entry) {
        reject(new Error("Key not found"));
        return;
      }
      
      if (entry.status === "complete") {
        resolve({ statusCode: entry.statusCode, response: entry.response });
        return;
      }
      entry.waiters.push({ resolve, reject });
    });
  }

 
  get size() {
    return this._store.size;
  }

 
  purgeExpired() {
    const now = Date.now();
    for (const [key, entry] of this._store) {
      if (now - entry.createdAt > this._ttlMs) {
        this._store.delete(key);
      }
    }
  }
}

module.exports = { IdempotencyStore };
