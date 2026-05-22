/**
 * Global error handler middleware.
 * Must be registered last (after all routes).
 */

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  console.error("[ERROR]", err.message ?? err);

  const status = err.status ?? err.statusCode ?? 500;
  res.status(status).json({
    error: err.message ?? "Internal server error",
  });
}

module.exports = { errorHandler };
