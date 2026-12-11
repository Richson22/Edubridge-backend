import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

const PAYSTACK_API = "https://api.paystack.co";

export class PaymentError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "PaymentError";
    this.status = status;
  }
}

export function newPaymentReference(prefix = "EB") {
  return `${prefix}-${randomBytes(16).toString("hex")}`;
}

function getSecretKey() {
  if (!env.paystackSecretKey) {
    throw new PaymentError("Paystack is not configured. Add its secret key to the backend .env file.", 503);
  }
  return env.paystackSecretKey;
}

async function paystackRequest(path, options = {}) {
  const secretKey = getSecretKey();
  let response;
  try {
    response = await fetch(`${PAYSTACK_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new PaymentError("Could not reach Paystack. Please try again.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new PaymentError("Paystack returned an unreadable response.");
  }

  if (!response.ok || result?.status !== true) {
    throw new PaymentError("Paystack could not complete the payment request.");
  }

  return result.data;
}

export async function initializePaystackPayment({
  email,
  reference,
  amountKobo,
  callbackUrl,
  metadata,
}) {
  const data = await paystackRequest("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      reference,
      amount: amountKobo,
      currency: "NGN",
      callback_url: callbackUrl,
      metadata,
    }),
  });

  let authorizationUrl;
  try {
    authorizationUrl = new URL(data.authorization_url);
  } catch {
    throw new PaymentError("Paystack returned an invalid checkout URL.");
  }

  if (
    authorizationUrl.protocol !== "https:" ||
    authorizationUrl.hostname !== "checkout.paystack.com" ||
    data.reference !== reference
  ) {
    throw new PaymentError("Paystack returned unexpected checkout details.");
  }

  return { authorizationUrl: authorizationUrl.toString() };
}

export function verifyPaystackWebhookSignature(rawBody, signature) {
  if (typeof signature !== "string" || !rawBody) return false;

  const expected = createHmac("sha512", getSecretKey()).update(rawBody).digest();
  let received;
  try {
    received = Buffer.from(signature, "hex");
  } catch {
    return false;
  }

  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function verifyPaystackPayment(reference) {
  return paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
}

export async function initiatePaystackRefund({ transaction, reference, amountKobo }) {
  return paystackRequest("/refund", {
    method: "POST",
    body: JSON.stringify({
      transaction,
      reference,
      amount: amountKobo,
    }),
  });
}

export async function retryPaystackRefundWithCustomerDetails({ refundId, accountNumber, bankId }) {
  return paystackRequest(`/refund/retry_with_customer_details/${encodeURIComponent(refundId)}`, {
    method: "POST",
    body: JSON.stringify({
      refund_account_details: {
        currency: "NGN",
        account_number: accountNumber,
        bank_id: bankId,
      },
    }),
  });
}
