import rateLimit from "express-rate-limit";

const chatMessageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (request) => request.user._id.toString(),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You are sending messages too quickly. Please wait a moment." },
});

export default chatMessageLimiter;
