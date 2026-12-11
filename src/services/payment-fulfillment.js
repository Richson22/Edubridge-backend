import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { notifyAdminsOfPaidServiceRequest } from "./admin-service-email.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import { PaymentError } from "./paystack.js";
import {
  canFulfillPayment,
  normalizeGatewayPaymentStatus,
  paystackPaymentMatches,
} from "../utils/payment-verification.js";

function createRequestId() {
  return `EB-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}

function formatNaira(amountKobo) {
  return `₦${(amountKobo / 100).toLocaleString("en-NG")}`;
}

async function fulfillPaidPayment(paymentId, gatewayData, reconciliation, allowFailed) {
  const session = await mongoose.startSession();
  let result;
  let createdServiceRequest;
  let repaired;

  try {
    await session.withTransaction(async () => {
      result = undefined;
      createdServiceRequest = undefined;
      repaired = false;
      const payment = await Payment.findById(paymentId)
        .select("+attachment.data")
        .session(session);
      if (!payment) throw new PaymentError("Payment record was not found.", 404);
      const alreadySuccessful = payment.status === "success";
      if (alreadySuccessful && !reconciliation) {
        result = payment;
        return;
      }
      if (!alreadySuccessful && !canFulfillPayment(payment.status, allowFailed)) {
        throw new PaymentError("This payment cannot be completed.", 409);
      }

      if (payment.kind === "wallet_funding") {
        const transaction = await WalletTransaction.findOne({ paymentId: payment._id }).session(session);
        if (!transaction) {
          repaired = true;
          await Wallet.findOneAndUpdate(
            { userId: payment.userId },
            { $inc: { balanceKobo: payment.baseAmountKobo } },
            { upsert: true, new: true, setDefaultsOnInsert: true, session },
          );
          await WalletTransaction.create([{
            userId: payment.userId,
            paymentId: payment._id,
            reference: payment.reference,
            kind: "funding",
            description: "Wallet funding",
            amountKobo: payment.baseAmountKobo,
            processingFeeKobo: payment.processingFeeKobo,
            paymentMethod: "Paystack",
            ...(reconciliation ? {
              adjustedBy: reconciliation.adminId,
              adjustmentReason: reconciliation.reason,
            } : {}),
          }], { session });
          await Notification.create([{
            userId: payment.userId,
            type: "wallet_funding",
            title: "Wallet funded",
            text: `${formatNaira(payment.baseAmountKobo)} has been added to your EduBridge Wallet.`,
          }], { session });
        }
      } else {
        const existingRequest = await ServiceRequest.findOne({ paymentId: payment._id }).session(session);
        if (!existingRequest) {
          repaired = true;
          const [serviceRequest] = await ServiceRequest.create([{
            publicId: createRequestId(),
            userId: payment.userId,
            paymentId: payment._id,
            serviceId: payment.serviceId,
            service: payment.serviceTitle,
            details: payment.details,
            amountKobo: payment.amountKobo,
            status: "In Progress",
            paymentMethod: "Paystack",
            attachment: payment.attachment,
          }], { session });
          createdServiceRequest = serviceRequest;
          await Notification.create([{
            userId: payment.userId,
            type: "service_request",
            title: "Service request submitted",
            text: `Your payment for ${payment.serviceTitle} was confirmed and your request is in progress.`,
          }], { session });
        }
      }

      payment.status = "success";
      payment.channel = gatewayData.channel || "";
      payment.gatewayTransactionId = gatewayData.id || null;
      payment.verifiedAt = new Date();
      payment.attachment = undefined;
      if (reconciliation) {
        payment.reconciliationHistory.push({
          adminId: reconciliation.adminId,
          issueId: reconciliation.issueId,
          reason: reconciliation.reason,
          verifiedAt: new Date(),
          gatewayTransactionId: String(gatewayData.id || ""),
          outcome: alreadySuccessful && !repaired ? "verified" : "fulfilled",
        });
      }
      await payment.save({ session });
      result = payment;
    });
  } finally {
    await session.endSession();
  }

  if (createdServiceRequest) {
    notifyAdminsOfPaidServiceRequest(createdServiceRequest);
  }

  return result;
}

export async function applyVerifiedPayment(reference, gatewayData, options = {}) {
  const payment = await Payment.findOne({ reference });
  if (!payment) throw new PaymentError("Payment reference was not found.", 404);
  if (!paystackPaymentMatches(payment, gatewayData)) {
    throw new PaymentError("The verified transaction details did not match this payment.");
  }

  const gatewayStatus = normalizeGatewayPaymentStatus(gatewayData.status);
  if (gatewayStatus !== "success") {
    if (gatewayStatus === "failed") {
      await Payment.updateOne(
        { _id: payment._id, status: "pending" },
        { $set: { status: "failed" } },
      );
    }
    if (options.adminId) {
      await Payment.updateOne(
        { _id: payment._id },
        {
          $push: {
            reconciliationHistory: {
              adminId: options.adminId,
              issueId: options.issueId,
              reason: options.reason,
              verifiedAt: new Date(),
              gatewayTransactionId: String(gatewayData.id || ""),
              outcome: gatewayStatus,
            },
          },
        },
      );
    }
    return { status: gatewayStatus };
  }

  if (payment.status === "success" && !options.adminId) {
    return { status: "success" };
  }
  if (payment.status === "failed" && !options.allowFailed) {
    return { status: "failed" };
  }

  const reconciliation = options.adminId ? {
    adminId: options.adminId,
    issueId: options.issueId,
    reason: options.reason,
  } : null;
  await fulfillPaidPayment(payment._id, gatewayData, reconciliation, options.allowFailed === true);
  return { status: "success" };
}
