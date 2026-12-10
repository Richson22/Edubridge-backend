import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { requireAuth } from "../middleware/require-auth.js";
import { sendPasswordResetEmail } from "../services/resend.js";
import { getSessionCookieName } from "../utils/session-cookie.js";
import User from "../models/User.js";

const router = Router();
const DAY_MS = 24 * 60 * 60 * 1000;
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Please try again later." },
});
const passwordResetRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many password reset requests. Please try again later." },
});
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many password reset attempts. Please try again later." },
});
const passwordResetMessage =
  "If an account exists for that email, reset instructions may be sent shortly. If you do not receive an email, contact support.";

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.nodeEnv === "production",
    sameSite: "lax",
    path: "/",
  };
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function getRequestSessionCookieName(request, response) {
  const cookieName = getSessionCookieName(request.get("x-edubridge-tab"));
  if (!cookieName) {
    response.status(400).json({ error: "This browser tab has an invalid session. Reload the page and try again." });
    return null;
  }
  return cookieName;
}

function setSessionCookie(response, cookieName, user, rememberMe = false) {
  const maxAge = rememberMe ? 30 * DAY_MS : DAY_MS;
  const token = jwt.sign(
    { sub: user.id, sessionVersion: user.sessionVersion || 0 },
    env.jwtSecret,
    { algorithm: "HS256", expiresIn: rememberMe ? "30d" : "1d" },
  );

  response.cookie(cookieName, token, { ...cookieOptions(), maxAge });
}

function validEmail(email) {
  return typeof email === "string" &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

router.post("/register", authLimiter, async (request, response, next) => {
  const cookieName = getRequestSessionCookieName(request, response);
  if (!cookieName) return;

  const { name, email, password } = request.body || {};
  const normalizedName = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (normalizedName.length < 2 || normalizedName.length > 80) {
    response.status(400).json({ error: "Enter a name between 2 and 80 characters." });
    return;
  }

  if (!validEmail(normalizedEmail)) {
    response.status(400).json({ error: "Enter a valid email address." });
    return;
  }

  if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
    response.status(400).json({ error: "Password must be at least 8 characters and no more than 72 bytes." });
    return;
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name: normalizedName,
      email: normalizedEmail,
      passwordHash,
    });

    setSessionCookie(response, cookieName, user);
    response.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (error?.code === 11000) {
      response.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    next(error);
  }
});

router.post("/login", authLimiter, async (request, response) => {
  const cookieName = getRequestSessionCookieName(request, response);
  if (!cookieName) return;

  const { email, password, rememberMe } = request.body || {};
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (!validEmail(normalizedEmail) || typeof password !== "string") {
    response.status(400).json({ error: "Enter a valid email address and password." });
    return;
  }

  const user = await User.findOne({ email: normalizedEmail }).select("+passwordHash");
  if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) {
    response.status(401).json({ error: "Invalid email or password." });
    return;
  }

  setSessionCookie(response, cookieName, user, rememberMe === true);
  response.status(200).json({ user: publicUser(user) });
});

router.post("/forgot-password", passwordResetRequestLimiter, async (request, response) => {
  const email = typeof request.body?.email === "string"
    ? request.body.email.trim().toLowerCase()
    : "";
  if (!validEmail(email)) {
    response.status(400).json({ error: "Enter a valid email address." });
    return;
  }
  if (!env.resend.configured) {
    response.status(503).json({ error: "Password recovery is temporarily unavailable. Configure Resend and try again." });
    return;
  }

  const user = await User.findOne({ email, active: true });
  if (!user) {
    response.status(200).json({ message: passwordResetMessage });
    return;
  }

  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  await User.updateOne(
    { _id: user._id },
    { $set: { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt } },
  );

  const resetUrl = new URL("/reset-password", env.clientOrigins[0]);
  resetUrl.searchParams.set("token", token);
  try {
    await sendPasswordResetEmail(email, resetUrl.toString());
  } catch (error) {
    console.error("Password reset email delivery failed:", error.message);
  }

  response.status(200).json({ message: passwordResetMessage });
});

router.post("/reset-password", passwordResetLimiter, async (request, response) => {
  const { token, password } = request.body || {};
  if (typeof token !== "string" || !/^[a-f\d]{64}$/i.test(token)) {
    response.status(400).json({ error: "This password reset link is invalid or expired. Request a new one." });
    return;
  }
  if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
    response.status(400).json({ error: "Password must be at least 8 characters and no more than 72 bytes." });
    return;
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  const resetCriteria = {
    passwordResetTokenHash: tokenHash,
    passwordResetExpiresAt: { $gt: new Date() },
    active: true,
  };
  const user = await User.findOne(resetCriteria).select("_id");
  if (!user) {
    response.status(400).json({ error: "This password reset link is invalid or expired. Request a new one." });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const updated = await User.updateOne(
    {
      ...resetCriteria,
      passwordResetExpiresAt: { $gt: new Date() },
      _id: user._id,
    },
    {
      $set: { passwordHash },
      $inc: { sessionVersion: 1 },
      $unset: { passwordResetTokenHash: "", passwordResetExpiresAt: "" },
    },
  );
  if (updated.modifiedCount !== 1) {
    response.status(400).json({ error: "This password reset link is invalid or expired. Request a new one." });
    return;
  }

  response.status(200).json({ message: "Your password has been updated. Sign in with your new password." });
});

router.post("/logout", (request, response) => {
  const cookieName = getRequestSessionCookieName(request, response);
  if (!cookieName) return;
  response.clearCookie(cookieName, cookieOptions());
  response.status(200).json({ message: "Signed out." });
});

router.get("/me", requireAuth, (request, response) => {
  response.status(200).json({ user: publicUser(request.user) });
});

export default router;
