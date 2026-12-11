import assert from "node:assert/strict";
import test from "node:test";
import WalletTransaction from "../src/models/WalletTransaction.js";
import {
  canFulfillPayment,
  normalizeGatewayPaymentStatus,
  normalizePaystackRefundStatus,
  paystackPaymentMatches,
  paystackRefundEventStatus,
} from "../src/utils/payment-verification.js";

const payment = {
  reference: "EB-reference",
  amountKobo: 10200,
  currency: "NGN",
  customerEmail: "student@example.com",
};

const gatewayData = {
  reference: payment.reference,
  amount: payment.amountKobo,
  currency: payment.currency,
  customer: { email: "STUDENT@example.com" },
  status: "success",
};

test("Paystack verification requires matching reference, amount, currency, and customer", () => {
  assert.equal(paystackPaymentMatches(payment, gatewayData), true);
  assert.equal(paystackPaymentMatches(payment, { ...gatewayData, reference: "other" }), false);
  assert.equal(paystackPaymentMatches(payment, { ...gatewayData, amount: 10201 }), false);
  assert.equal(paystackPaymentMatches(payment, { ...gatewayData, currency: "USD" }), false);
  assert.equal(paystackPaymentMatches(payment, { ...gatewayData, customer: {} }), false);
});

test("only successful gateway payments fulfil, and failed payments need a trusted recovery path", () => {
  assert.equal(normalizeGatewayPaymentStatus("success"), "success");
  assert.equal(normalizeGatewayPaymentStatus("failed"), "failed");
  assert.equal(normalizeGatewayPaymentStatus("pending"), "pending");
  assert.equal(canFulfillPayment("pending"), true);
  assert.equal(canFulfillPayment("failed"), false);
  assert.equal(canFulfillPayment("failed", true), true);
  assert.equal(canFulfillPayment("success", true), false);
  assert.equal(canFulfillPayment("refunded", true), false);
});

test("wallet ledger uniquely binds a payment to one credit or debit", () => {
  assert.equal(WalletTransaction.schema.path("paymentId").options.unique, true);
});

test("refund events and provider statuses are normalized without treating unknown events as success", () => {
  assert.equal(paystackRefundEventStatus("refund.processed"), "processed");
  assert.equal(paystackRefundEventStatus("refund.failed"), "failed");
  assert.equal(paystackRefundEventStatus("charge.success"), null);
  assert.equal(normalizePaystackRefundStatus("processed"), "processed");
  assert.equal(normalizePaystackRefundStatus("needs-attention"), "needs-attention");
  assert.equal(normalizePaystackRefundStatus("unknown"), "pending");
});
