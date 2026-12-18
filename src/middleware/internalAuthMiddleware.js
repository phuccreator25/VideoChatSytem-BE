import env from "../config/env.js";

/**
 * Protect internal/n8n webhook endpoints using a shared `x-api-key` header.
 */
export const internalAuthMiddleware = (req, res, next) => {
  if (!env.INTERNAL_API_KEY) {
    return res.status(503).json({
      success: false,
      message: "Internal API key is not configured",
    });
  }

  const apiKey = req.headers["x-api-key"];
  if (!apiKey || apiKey !== env.INTERNAL_API_KEY) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized internal request",
    });
  }

  next();
};
