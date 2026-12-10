import "dotenv/config";

const port = Number(process.env.PORT || 4000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a whole number between 1 and 65535.");
}

const mongoUri = process.env.MONGODB_URI?.trim();

if (!mongoUri) {
  throw new Error("MONGODB_URI is required. Set it in the backend .env file.");
}

const jwtSecret = process.env.JWT_SECRET?.trim();

if (!jwtSecret || Buffer.byteLength(jwtSecret) < 32) {
  throw new Error("JWT_SECRET must be set to a random value of at least 32 bytes.");
}

const clientOrigins = (process.env.CLIENT_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (clientOrigins.length === 0) {
  throw new Error("Set at least one frontend origin in CLIENT_ORIGINS.");
}

const paystackMode = process.env.PAYSTACK_MODE?.trim() || "test";
if (!["test", "live"].includes(paystackMode)) {
  throw new Error("PAYSTACK_MODE must be either test or live.");
}

const paystackSecretKey = process.env.PAYSTACK_SECRET_KEY?.trim() || "";
const expectedPaystackPrefix = paystackMode === "live" ? "sk_live_" : "sk_test_";
if (paystackSecretKey && !paystackSecretKey.startsWith(expectedPaystackPrefix)) {
  throw new Error(`PAYSTACK_SECRET_KEY must use the ${paystackMode} key prefix.`);
}

const resendApiKey = process.env.RESEND_API_KEY?.trim() || "";
const resendFromEmail = process.env.RESEND_FROM_EMAIL?.trim() || "";
const hasResendSettings = Boolean(resendApiKey || resendFromEmail);
const resendConfigured = Boolean(resendApiKey && resendFromEmail);

if (hasResendSettings && !resendConfigured) {
  throw new Error("Configure RESEND_API_KEY and RESEND_FROM_EMAIL together.");
}

export const env = Object.freeze({
  port,
  mongoUri,
  jwtSecret,
  clientOrigins,
  paystackMode,
  paystackSecretKey,
  resend: Object.freeze({
    apiKey: resendApiKey,
    fromEmail: resendFromEmail,
    configured: resendConfigured,
  }),
  nodeEnv: process.env.NODE_ENV || "development",
});
