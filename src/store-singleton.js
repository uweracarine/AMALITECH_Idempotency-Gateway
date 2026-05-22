

const { IdempotencyStore } = require("./store");

const store = new IdempotencyStore();


const PURGE_INTERVAL_MS = 10 * 60 * 1000;
const purgeTimer = setInterval(() => store.purgeExpired(), PURGE_INTERVAL_MS);
purgeTimer.unref(); // Don't keep the process alive just for this timer

module.exports = { store };
