import mongoose from "mongoose";
import {
  newPaymentReference,
  PaymentError,
  initiatePaystackRefund,
  retryPaystackRefundWithCustomerDetails,
  verifyPaystackPayment,
} from "./paystack.js";
import { applyVerifiedPayment } from "./payment-fulfillment.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import PaymentIssue from "../models/PaymentIssue.js";
import Refund from "../models/Refund.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import {
  normalizePaystackRefundStatus,
  paystackRefundEventStatus,
} from "../utils/payment-verification.js";

function formatNaira(amountKobo) {
  return `₦${(amountKobo / 100).toLocaleString("en-NG")}`;
}

async function createWalletAdjustment({
  session,
  userId,
  customerEmail,
  amountKobo,
  direction,
  adminId,
  reason,
}) {
  const reference = newPaymentReference("ADJ");
  const [payment] = await Payment.create([{
    userId,
    customerEmail,
    reference,
    kind: "wallet_adjustment",
    amountKobo,
    baseAmountKobo: amountKobo,
    processingFeeKobo: 0,
    currency: "NGN",
    status: "success",
    verifiedAt: new Date(),
    details: { adjustmentReason: reason },
  }], { session });

  const change = direction === "debit" ? -amountKobo : amountKobo;
  const wallet = await Wallet.findOneAndUpdate(
    {
      userId,
      ...(direction === "debit" ? { balanceKobo: { $gte: amountKobo } } : {}),
    },
    { $inc: { balanceKobo: change } },
    { upsert: direction !== "debit", new: true, setDefaultsOnInsert: true, session },
  );
  if (!wallet) {
    throw new PaymentError("The wallet does not have enough available funds to reserve this refund.", 409);
  }

  await WalletTransaction.create([{
    userId,
    paymentId: payment._id,
    reference,
    kind: "adjustment",
    description: direction === "debit" ? "Balance reserved for Paystack refund" : "Refund reserve returned to wallet",
    amountKobo: change,
    processingFeeKobo: 0,
    paymentMethod: "EduBridge Wallet",
    adjustedBy: adminId,
    adjustmentReason: reason,
  }], { session });
  return payment;
}

async function settleRefund(refundId, status, gatewayData = {}) {
  const session = await mongoose.startSession();
  let finalStatus = status;
  let notification;

  try {
    await session.withTransaction(async () => {
      const refund = await Refund.findById(refundId).session(session);
      if (!refund || refund.method !== "paystack") return;
      if (refund.status === "processed" || refund.status === "failed") {
        finalStatus = refund.status;
        return;
      }

      const payment = await Payment.findById(refund.originalPaymentId).session(session);
      if (!payment) throw new PaymentError("The original payment for this refund was not found.", 404);
      const now = new Date();
      refund.status = status;
      refund.providerUpdatedAt = now;
      refund.providerReference = String(gatewayData.id || gatewayData.refund_reference || refund.providerReference || "");
      if (status === "failed") {
        refund.failureReason = typeof gatewayData.message === "string"
          ? gatewayData.message.slice(0, 500)
          : "Paystack could not process this refund.";
        if (refund.walletDebitKobo > 0 && !refund.walletDebitReversed) {
          await createWalletAdjustment({
            session,
            userId: refund.userId,
            customerEmail: payment.customerEmail,
            amountKobo: refund.walletDebitKobo,
            direction: "credit",
            adminId: refund.adminId,
            reason: `Refund ${refund.reference} failed; restore the reserved wallet balance.`,
          });
          refund.walletDebitReversed = true;
        }
        await ServiceRequest.updateOne(
          { paymentId: payment._id, refundId: refund._id },
          { $set: { refundPending: false } },
          { session },
        );
        if (refund.issueId) {
          await PaymentIssue.updateOne(
            { _id: refund.issueId },
            {
              $set: {
                adminResponse: "Paystack could not process this refund. Your report remains under review.",
                lastUpdatedBy: refund.adminId,
              },
            },
            { session },
          );
        }
        notification = {
          userId: refund.userId,
          type: "payment_refund",
          title: "Refund could not be completed",
          text: `Your refund for ${payment.reference} could not be completed. Contact support if you need help.`,
        };
      }

      if (status === "processed") {
        refund.processedAt = now;
        payment.status = "refunded";
        await payment.save({ session });
        await ServiceRequest.updateOne(
          { paymentId: payment._id, refundId: refund._id },
          { $set: { status: "Cancelled", refundPending: false } },
          { session },
        );
        if (refund.issueId) {
          await PaymentIssue.updateOne(
            { _id: refund.issueId },
            {
              $set: {
                status: "Resolved",
                resolutionDetails: `Paystack processed refund ${refund.reference}.`,
                resolvedAt: now,
                lastUpdatedBy: refund.adminId,
              },
            },
            { session },
          );
        }
        notification = {
          userId: refund.userId,
          type: "payment_refund",
          title: "Refund processed",
          text: `${formatNaira(refund.amountKobo)} has been refunded through Paystack.`,
        };
      }

      if (status === "needs-attention" && refund.status !== "needs-attention" && refund.issueId) {
        await PaymentIssue.updateOne(
          { _id: refund.issueId },
          {
            $set: {
              adminResponse: "Paystack needs additional bank details to complete this refund. Support will follow up.",
              lastUpdatedBy: refund.adminId,
            },
          },
          { session },
        );
        notification = {
          userId: refund.userId,
          type: "payment_refund",
          title: "Refund needs additional details",
          text: "Paystack requested additional details to complete your refund. Support will follow up.",
        };
      }

      if (notification) {
        const [created] = await Notification.create([notification], { session });
        notification = created;
      }
      await refund.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return { status: finalStatus, notification };
}

export async function beginAdminRefund({ issueId, adminId, reason }) {
  const issue = await PaymentIssue.findById(issueId);
  if (!issue?.paymentId) {
    throw new PaymentError("This report is not linked to a payment record that can be refunded.", 409);
  }
  const payment = await Payment.findOne({ _id: issue.paymentId, userId: issue.userId });
  if (!payment || payment.status !== "success") {
    throw new PaymentError("Only a successfully verified payment can be refunded.", 409);
  }
  if (!["wallet_funding", "service_payment"].includes(payment.kind)) {
    throw new PaymentError("This payment type is not eligible for a refund.", 409);
  }

  const isWalletServicePayment =
    payment.kind === "service_payment" && payment.reference.startsWith("WALLET-");
  if (isWalletServicePayment) {
    const session = await mongoose.startSession();
    let result;
    try {
      await session.withTransaction(async () => {
        const currentPayment = await Payment.findById(payment._id).session(session);
        const serviceRequest = await ServiceRequest.findOne({ paymentId: payment._id }).session(session);
        if (currentPayment?.status !== "success" || !serviceRequest) {
          throw new PaymentError("The wallet payment is no longer eligible for a refund.", 409);
        }
        if (!["In Progress", "Rejected"].includes(serviceRequest.status) || serviceRequest.refundPending) {
          throw new PaymentError("Only uncompleted requests can be refunded.", 409);
        }
        if (await Refund.exists({ originalPaymentId: currentPayment._id }).session(session)) {
          throw new PaymentError("A refund has already been recorded for this payment.", 409);
        }

        const [refundPayment] = await Payment.create([{
          userId: currentPayment.userId,
          customerEmail: currentPayment.customerEmail,
          reference: newPaymentReference("REFUND"),
          kind: "service_refund",
          amountKobo: currentPayment.amountKobo,
          baseAmountKobo: currentPayment.amountKobo,
          processingFeeKobo: 0,
          currency: currentPayment.currency,
          status: "success",
          serviceId: currentPayment.serviceId,
          serviceTitle: currentPayment.serviceTitle,
          details: { originalReference: currentPayment.reference },
          verifiedAt: new Date(),
        }], { session });
        const [refund] = await Refund.create([{
          originalPaymentId: currentPayment._id,
          issueId: issue._id,
          reference: refundPayment.reference,
          userId: currentPayment.userId,
          adminId,
          amountKobo: currentPayment.amountKobo,
          currency: currentPayment.currency,
          method: "wallet",
          status: "processed",
          reason,
          processedAt: new Date(),
        }], { session });
        const wallet = await Wallet.findOneAndUpdate(
          { userId: currentPayment.userId },
          { $inc: { balanceKobo: currentPayment.amountKobo } },
          { upsert: true, new: true, setDefaultsOnInsert: true, session },
        );
        await WalletTransaction.create([{
          userId: currentPayment.userId,
          paymentId: refundPayment._id,
          reference: refund.reference,
          kind: "service_refund",
          description: `Admin refund for ${currentPayment.serviceTitle}`,
          amountKobo: currentPayment.amountKobo,
          processingFeeKobo: 0,
          paymentMethod: "EduBridge Wallet",
          adjustedBy: adminId,
          adjustmentReason: reason,
        }], { session });

        currentPayment.status = "refunded";
        await currentPayment.save({ session });
        serviceRequest.status = "Cancelled";
        serviceRequest.refundPaymentId = refundPayment._id;
        serviceRequest.refundId = refund._id;
        await serviceRequest.save({ session });
        issue.status = "Resolved";
        issue.resolutionDetails = `₦${(currentPayment.amountKobo / 100).toLocaleString("en-NG")} was credited to the EduBridge Wallet.`;
        issue.resolvedAt = new Date();
        issue.lastUpdatedBy = adminId;
        await issue.save({ session });
        const [createdNotification] = await Notification.create([{
          userId: currentPayment.userId,
          type: "payment_refund",
          title: "Refund credited to your wallet",
          text: `${formatNaira(currentPayment.amountKobo)} has been returned to your EduBridge Wallet.`,
        }], { session });
        result = { refund, balanceKobo: wallet.balanceKobo, notification: createdNotification };
      });
    } finally {
      await session.endSession();
    }
    return result;
  }

  const gatewayData = await verifyPaystackPayment(payment.reference);
  const verified = await applyVerifiedPayment(payment.reference, gatewayData, {
    allowFailed: false,
    adminId,
    issueId: issue._id,
    reason: `Pre-refund verification: ${reason}`,
  });
  if (verified.status !== "success") {
    throw new PaymentError("Paystack has not confirmed this payment as successful.", 409);
  }

  const session = await mongoose.startSession();
  let refund;
  try {
    await session.withTransaction(async () => {
      const currentPayment = await Payment.findById(payment._id).session(session);
      if (currentPayment?.status !== "success") {
        throw new PaymentError("The original payment is not available for a refund.", 409);
      }
      const existingRefund = await Refund.findOne({ originalPaymentId: currentPayment._id }).session(session);
      if (existingRefund && !["pending", "failed"].includes(existingRefund.status)) {
        throw new PaymentError("A refund is already pending or has been processed.", 409);
      }
      if (payment.kind === "service_payment") {
        const serviceRequest = await ServiceRequest.findOne({ paymentId: payment._id }).session(session);
        const sameRefundIsPending =
          existingRefund &&
          serviceRequest?.refundId?.equals(existingRefund._id) &&
          serviceRequest.refundPending;
        if (
          !serviceRequest ||
          !["In Progress", "Rejected"].includes(serviceRequest.status) ||
          (serviceRequest.refundPending && !sameRefundIsPending)
        ) {
          throw new PaymentError("Only uncompleted requests can be refunded.", 409);
        }
      }

      if (existingRefund) {
        refund = existingRefund;
        refund.status = "pending";
        refund.failureReason = "";
        refund.adminId = adminId;
        refund.reason = reason;
        refund.issueId = issue._id;
        refund.requestedAt = new Date();
      } else {
        [refund] = await Refund.create([{
          originalPaymentId: currentPayment._id,
          issueId: issue._id,
          reference: newPaymentReference("REFUND"),
          userId: currentPayment.userId,
          adminId,
          amountKobo: currentPayment.amountKobo,
          currency: currentPayment.currency,
          method: "paystack",
          status: "pending",
          reason,
        }], { session });
      }

      if (
        payment.kind === "wallet_funding" &&
        (refund.walletDebitKobo === 0 || refund.walletDebitReversed)
      ) {
        const debitPayment = await createWalletAdjustment({
          session,
          userId: currentPayment.userId,
          customerEmail: currentPayment.customerEmail,
          amountKobo: currentPayment.baseAmountKobo,
          direction: "debit",
          adminId,
          reason: `Reserve wallet funds for Paystack refund ${refund.reference}. ${reason}`,
        });
        refund.walletDebitKobo = currentPayment.baseAmountKobo;
        refund.walletDebitPaymentId = debitPayment._id;
        refund.walletDebitReversed = false;
      }
      await refund.save({ session });

      if (payment.kind === "service_payment") {
        await ServiceRequest.updateOne(
          { paymentId: payment._id },
          { $set: { refundPending: true, refundId: refund._id } },
          { session },
        );
      }
      issue.status = "Under Review";
      issue.adminResponse = "Your refund request has been submitted to the payment provider. We will update you when it is processed.";
      issue.lastUpdatedBy = adminId;
      await issue.save({ session });
      await Notification.create([{
        userId: issue.userId,
        type: "payment_refund",
        title: "Refund request submitted",
        text: `Your refund request for ${payment.reference} was submitted for processing.`,
      }], { session });
    });
  } finally {
    await session.endSession();
  }

  const providerRefund = await initiatePaystackRefund({
    transaction: payment.reference,
    reference: refund.reference,
    amountKobo: refund.amountKobo,
  });
  const refundId = refund._id;
  const status = normalizePaystackRefundStatus(providerRefund.status);
  const settled = status === "processed" || status === "failed"
    ? await settleRefund(refundId, status, providerRefund)
    : null;
  refund = await Refund.findOneAndUpdate(
    { _id: refundId, status: { $nin: ["processed", "failed"] } },
    {
      $set: {
        status,
        providerReference: String(providerRefund.id || providerRefund.reference || ""),
        providerUpdatedAt: new Date(),
        ...(status === "processed" ? { processedAt: new Date() } : {}),
      },
    },
    { new: true },
  );
  if (!refund) refund = await Refund.findById(refundId);
  return { refund, notification: settled?.notification || null };
}

export async function processPaystackRefundWebhook(event, data) {
  const status = paystackRefundEventStatus(event);
  if (!status || !data || typeof data !== "object") return false;
  const references = [data.refund_reference, data.reference]
    .filter((value) => typeof value === "string" && value.length > 0);
  const query = [];
  if (references.length) query.push({ reference: { $in: references } });
  if (data.id != null) query.push({ providerReference: String(data.id) });
  if (!query.length) return false;

  let refund = query.length ? await Refund.findOne({ $or: query }) : null;
  const transactionReference =
    data.transaction_reference ||
    data.transaction?.reference;
  if (!refund && typeof transactionReference === "string") {
    const payment = await Payment.findOne({ reference: transactionReference }).select("_id");
    if (payment) {
      refund = await Refund.findOne({ originalPaymentId: payment._id });
    }
  }
  if (!refund || refund.method !== "paystack") return false;
  const payment = await Payment.findById(refund.originalPaymentId);
  if (!payment) return false;
  if (transactionReference && transactionReference !== payment.reference) return false;
  if (data.amount != null && Number(data.amount) !== refund.amountKobo) return false;
  if (data.currency && data.currency !== refund.currency) return false;

  await settleRefund(refund._id, status, data);
  return true;
}

export async function submitRefundBankDetails({ issueId, adminId, accountNumber, bankId }) {
  const refund = await Refund.findOne({ issueId, method: "paystack", status: "needs-attention" });
  if (!refund || !refund.providerReference) {
    throw new PaymentError("No Paystack refund is awaiting customer bank details for this issue.", 409);
  }

  const providerRefund = await retryPaystackRefundWithCustomerDetails({
    refundId: refund.providerReference,
    accountNumber,
    bankId,
  });
  const status = normalizePaystackRefundStatus(providerRefund.status);
  const now = new Date();
  if (status === "processed" || status === "failed") {
    await settleRefund(refund._id, status, providerRefund);
  }
  const updatedRefund = await Refund.findOneAndUpdate(
    { _id: refund._id, status: "needs-attention" },
    {
      $set: {
        status,
        providerReference: String(providerRefund.id || refund.providerReference),
        providerUpdatedAt: now,
        bankDetailsSubmittedBy: adminId,
        bankDetailsSubmittedAt: now,
      },
    },
    { new: true },
  );
  return updatedRefund || Refund.findById(refund._id);
}
