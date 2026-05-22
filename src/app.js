

const express = require("express");
const { idempotencyMiddleware } = require("./middleware/idempotency");
const { errorHandler } = require("./middleware/errorHandler");
const paymentRouter = require("./routes/payment");

function createApp() {
  const app = express();

  
  app.use(express.json());

  
  app.get("/health", (_req, res) => res.json({ status: "ok" }));

  
  app.use(idempotencyMiddleware);

  
  app.use("/", paymentRouter);

  
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
