

const { createApp } = require("./app");

const PORT = process.env.PORT ?? 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`FinSafe Idempotency API listening on http://localhost:${PORT}`);
  console.log(`  POST /process-payment  — process a payment`);
  console.log(`  GET  /health           — health check`);
});
