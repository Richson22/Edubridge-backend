const REFUND_EVENTS = new Map([
  ["refund.pending", "pending"],
  ["refund.processing", "processing"],
  ["refund.needs-attention", "needs-attention"],
  ["refund.failed", "failed"],
  ["refund.processed", "processed"],
]);

const REFUND_STATUSES = new Set(["pending", "processing", "needs-attention", "failed", "processed"]);

export function paystackPaymentMatches(payment, gatewayData) {
  return gatewayData?.reference === payment.reference &&
    gatewayData?.amount === payment.amountKobo &&
    gatewayData?.currency === payment.currency &&
    typeof gatewayData?.customer?.email === "string" &&
    gatewayData.customer.email.toLowerCase() === payment.customerEmail.toLowerCase();
}

export function normalizeGatewayPaymentStatus(status) {
  if (status === "success") return "success";
  if (status === "failed") return "failed";
  return "pending";
}

export function canFulfillPayment(status, allowFailed = false) {
  return status === "pending" || (status === "failed" && allowFailed);
}

export function paystackRefundEventStatus(event) {
  return REFUND_EVENTS.get(event) || null;
}

export function normalizePaystackRefundStatus(status) {
  return REFUND_STATUSES.has(status) ? status : "pending";
}
