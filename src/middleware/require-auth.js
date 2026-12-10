import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import User from "../models/User.js";
import { getSessionCookieName } from "../utils/session-cookie.js";

export async function requireAuth(request, response, next) {
  const cookieName = getSessionCookieName(request.get("x-edubridge-tab"));
  if (!cookieName) {
    response.status(400).json({ error: "This browser tab has an invalid session. Reload the page and sign in again." });
    return;
  }
  const token = request.cookies?.[cookieName];

  if (!token) {
    response.status(401).json({ error: "Sign in to continue." });
    return;
  }

  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] });
  } catch {
    response.status(401).json({ error: "Your session has expired. Sign in again." });
    return;
  }

  if (typeof payload === "string" || !payload.sub) {
    response.status(401).json({ error: "Your session is invalid. Sign in again." });
    return;
  }

  const tokenVersion = payload.sessionVersion ?? 0;
  if (!Number.isSafeInteger(tokenVersion) || tokenVersion < 0) {
    response.status(401).json({ error: "Your session is invalid. Sign in again." });
    return;
  }

  const user = await User.findById(payload.sub);
  if (
    !user ||
    !user.active ||
    tokenVersion !== (user.sessionVersion || 0)
  ) {
    response.status(401).json({ error: "Your account could not be found. Sign in again." });
    return;
  }

  request.user = user;
  next();
}

export function requireRole(...roles) {
  return (request, response, next) => {
    if (!request.user || !roles.includes(request.user.role)) {
      response.status(403).json({ error: "You do not have permission to access this resource." });
      return;
    }

    next();
  };
}
