import { Router } from "express";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { requireAuth, requireRole } from "../middleware/require-auth.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import PaymentIssue from "../models/PaymentIssue.js";
import Refund from "../models/Refund.js";
import User from "../models/User.js";
import { applyVerifiedPayment } from "../services/payment-fulfillment.js";
import { beginAdminRefund, submitRefundBankDetails } from "../services/payment-refunds.js";
import { PaymentError, verifyPaystackPayment } from "../services/paystack.js";

const router = Router();
const VALID_STATUSES = ["Submitted", "Under Review", "Payment Confirmed", "Resolved", "Rejected"];
const adminPaymentActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
router.use(requireAuth, requireRole("admin"));

function normalizedText(value, maxLength) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length <= maxLength ? text : null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function serializeIssue(issue, refund) {
  const payment = issue.paymentId && typeof issue.paymentId === "object"
    ? issue.paymentId
    : null;
  const student = issue.userId && typeof issue.userId === "object"
    ? issue.userId
    : null;
  return {
    id: issue._id,
    student: {
      id: student?._id || issue.userId,
      name: student?.name || "Unknown",
      email: student?.email || "",
    },
    paymentReference: issue.paymentReference,
    amountKobo: issue.amountKobo,
    paymentDate: issue.paymentDate,
    category: issue.category,
    description: issue.description,
    status: issue.status,
    adminResponse: issue.adminResponse,
    resolutionDetails: issue.resolutionDetails,
    internalNotes: (issue.internalNotes || []).map((note) => ({
      adminId: note.adminId,
      note: note.note,
      createdAt: note.createdAt,
    })),
    hasReceipt: Boolean(issue.receipt?.fileName),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    payment: payment ? {
      reference: payment.reference,
      kind: payment.kind,
      status: payment.status,
      amountKobo: payment.amountKobo,
      baseAmountKobo: payment.baseAmountKobo,
      processingFeeKobo: payment.processingFeeKobo,
      currency: payment.currency,
      channel: payment.channel || "",
      createdAt: payment.createdAt,
      verifiedAt: payment.verifiedAt || null,
    } : null,
    refund: refund ? {
      reference: refund.reference,
      providerReference: refund.providerReference,
      amountKobo: refund.amountKobo,
      method: refund.method,
      status: refund.status,
      reason: refund.reason,
      requestedAt: refund.requestedAt,
      processedAt: refund.processedAt || null,
      failureReason: refund.failureReason,
    } : null,
  };
}

function respondError(response, error) {
  if (error instanceof PaymentError) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  if (error?.code === 11000) {
    response.status(409).json({ error: "A refund or payment adjustment has already been recorded for this transaction." });
    return;
  }
  if (status === "Resolved" && !resolutionText) {
    response.status(400).json({ error: "Add resolution details before resolving a payment issue." });
    return;
  }
  console.error("Payment issue operation failed:", error);
  response.status(500).json({ error: "The payment issue could not be updated." });
}

router.get("/", async (request, response) => {
  const { status, q } = request.query;
  const filter = {};
  if (typeof status === "string" && status !== "All") {
    if (!VALID_STATUSES.includes(status)) {
      response.status(400).json({ error: "Choose a valid payment issue status." });
      return;
    }
    filter.status = status;
  }
  const referenceQuery = typeof q === "string" ? q.trim().slice(0, 100) : "";
  if (referenceQuery) {
    const matcher = { $regex: escapeRegex(referenceQuery), $options: "i" };
    const students = await User.find({
      role: "student",
      $or: [{ name: matcher }, { email: matcher }],
    }).select("_id").lean();
    filter.$or = [
      { paymentReference: matcher },
      { userId: { $in: students.map((student) => student._id) } },
    ];
  }

  const issues = await PaymentIssue.find(filter)
    .populate({ path: "userId", select: "name email" })
    .populate({ path: "paymentId", select: "reference kind status amountKobo baseAmountKobo processingFeeKobo currency channel createdAt verifiedAt" })
    .sort({ createdAt: -1 })
    .limit(250)
    .lean();
  const paymentIds = issues
    .map((issue) => issue.paymentId?._id)
    .filter(Boolean);
  const refunds = await Refund.find({ originalPaymentId: { $in: paymentIds } }).lean();
  const refundsByPayment = new Map(refunds.map((refund) => [String(refund.originalPaymentId), refund]));
  response.status(200).json({
    issues: issues.map((issue) =>
      serializeIssue(issue, refundsByPayment.get(String(issue.paymentId?._id)))),
  });
});

router.get("/:issueId/receipt", async (request, response) => {
  if (!mongoose.isValidObjectId(request.params.issueId)) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  const issue = await PaymentIssue.findById(request.params.issueId).select("+receipt.data");
  if (!issue?.receipt?.data) {
    response.status(404).json({ error: "No payment receipt is available." });
    return;
  }

  const fileName = issue.receipt.fileName.replace(/["\\\r\n]/g, "_");
  response
    .set("Content-Type", issue.receipt.contentType)
    .set("Content-Disposition", `attachment; filename="${fileName}"`)
    .set("X-Content-Type-Options", "nosniff")
    .send(issue.receipt.data);
});

router.patch("/:issueId", async (request, response) => {
  if (!mongoose.isValidObjectId(request.params.issueId)) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  const { status, adminResponse, resolutionDetails, internalNote } = request.body || {};
  if (status !== undefined && !VALID_STATUSES.includes(status)) {
    response.status(400).json({ error: "Choose a valid payment issue status." });
    return;
  }
  const responseText = adminResponse === undefined ? undefined : normalizedText(adminResponse, 2000);
  const resolutionText = resolutionDetails === undefined ? undefined : normalizedText(resolutionDetails, 2000);
  const noteText = internalNote === undefined ? undefined : normalizedText(internalNote, 2000);
  if (
    (adminResponse !== undefined && responseText === null) ||
    (resolutionDetails !== undefined && resolutionText === null) ||
    (internalNote !== undefined && (!noteText || noteText.length === 0))
  ) {
    response.status(400).json({ error: "Responses and notes must contain no more than 2000 characters." });
    return;
  }
  if (status === undefined && adminResponse === undefined && resolutionDetails === undefined && internalNote === undefined) {
    response.status(400).json({ error: "Provide a status, response, resolution, or internal note." });
    return;
  }

  const session = await mongoose.startSession();
  let issue;
  let notifyStudent = false;
  try {
    await session.withTransaction(async () => {
      issue = await PaymentIssue.findById(request.params.issueId).session(session);
      if (!issue) return;
      if (status !== undefined) issue.status = status;
      if (responseText !== undefined) issue.adminResponse = responseText;
      if (resolutionText !== undefined) issue.resolutionDetails = resolutionText;
      if (noteText) issue.internalNotes.push({ adminId: request.user._id, note: noteText });
      issue.lastUpdatedBy = request.user._id;
      if (status === "Resolved" || status === "Rejected") issue.resolvedAt = new Date();
      else if (status !== undefined) issue.resolvedAt = undefined;
      await issue.save({ session });
      notifyStudent = status !== undefined || responseText !== undefined || resolutionText !== undefined;
      if (notifyStudent) {
        const parts = [];
        if (status !== undefined) parts.push(`Status: ${status}.`);
        if (responseText) parts.push(responseText);
        if (resolutionText) parts.push(`Resolution: ${resolutionText}`);
        await Notification.create([{
          userId: issue.userId,
          type: "payment_issue",
          title: "Payment issue updated",
          text: parts.join(" ").slice(0, 500) || "Your payment issue was updated.",
        }], { session });
      }
    });
  } finally {
    await session.endSession();
  }
  if (!issue) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  const [refund, populatedIssue] = await Promise.all([
    issue.paymentId ? Refund.findOne({ originalPaymentId: issue.paymentId }).lean() : null,
    PaymentIssue.findById(issue._id)
      .populate({ path: "userId", select: "name email" })
      .populate({ path: "paymentId", select: "reference kind status amountKobo baseAmountKobo processingFeeKobo currency channel createdAt verifiedAt" })
      .lean(),
  ]);
  response.status(200).json({ issue: serializeIssue(populatedIssue, refund) });
});

router.post("/:issueId/verify", adminPaymentActionLimiter, async (request, response) => {
  const reason = normalizedText(request.body?.reason, 1000);
  if (!reason) {
    response.status(400).json({ error: "Enter an audit reason of no more than 1000 characters." });
    return;
  }
  if (!mongoose.isValidObjectId(request.params.issueId)) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  try {
    const issue = await PaymentIssue.findById(request.params.issueId);
    if (!issue) {
      response.status(404).json({ error: "Payment issue not found." });
      return;
    }
    const payment = issue.paymentId
      ? await Payment.findOne({ _id: issue.paymentId, userId: issue.userId })
      : await Payment.findOne({ reference: issue.paymentReference, userId: issue.userId });
    if (!payment) {
      response.status(409).json({ error: "This report is not linked to a payment record that can be reconciled." });
      return;
    }
    if (
      !["wallet_funding", "service_payment"].includes(payment.kind) ||
      payment.reference.startsWith("WALLET-")
    ) {
      response.status(409).json({ error: "This reference is not a Paystack payment that can be reconciled." });
      return;
    }
    const gatewayData = await verifyPaystackPayment(payment.reference);
    const result = await applyVerifiedPayment(payment.reference, gatewayData, {
      allowFailed: true,
      adminId: request.user._id,
      issueId: issue._id,
      reason,
    });

    if (result.status === "success") {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const currentIssue = await PaymentIssue.findById(issue._id).session(session);
          if (!currentIssue) return;
          if (!["Resolved", "Rejected"].includes(currentIssue.status)) {
            currentIssue.status = "Payment Confirmed";
          }
          currentIssue.lastUpdatedBy = request.user._id;
          await currentIssue.save({ session });
          await Notification.create([{
            userId: issue.userId,
            type: "payment_issue",
            title: "Payment confirmed",
            text: `We verified payment ${payment.reference}. Your report is being reviewed.`,
          }], { session });
        });
      } finally {
        await session.endSession();
      }
    }
    const [populatedIssue, refund] = await Promise.all([
      PaymentIssue.findById(issue._id)
        .populate({ path: "userId", select: "name email" })
        .populate({ path: "paymentId", select: "reference kind status amountKobo baseAmountKobo processingFeeKobo currency channel createdAt verifiedAt" })
        .lean(),
      Refund.findOne({ originalPaymentId: payment._id }).lean(),
    ]);
    response.status(200).json({
      ...result,
      reference: payment.reference,
      issue: serializeIssue(populatedIssue, refund),
    });
  } catch (error) {
    respondError(response, error);
  }
});

router.post("/:issueId/refund", adminPaymentActionLimiter, async (request, response) => {
  const reason = normalizedText(request.body?.reason, 1000);
  if (!reason) {
    response.status(400).json({ error: "Enter a refund reason of no more than 1000 characters." });
    return;
  }
  if (!mongoose.isValidObjectId(request.params.issueId)) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  try {
    const result = await beginAdminRefund({
      issueId: request.params.issueId,
      adminId: request.user._id,
      reason,
    });
    const [populatedIssue, refund] = await Promise.all([
      PaymentIssue.findById(request.params.issueId)
        .populate({ path: "userId", select: "name email" })
        .populate({ path: "paymentId", select: "reference kind status amountKobo baseAmountKobo processingFeeKobo currency channel createdAt verifiedAt" })
        .lean(),
      Refund.findOne({ issueId: request.params.issueId }).lean(),
    ]);
    response.status(200).json({
      issue: serializeIssue(populatedIssue, refund),
      refund: {
        reference: result.refund.reference,
        providerReference: result.refund.providerReference,
        amountKobo: result.refund.amountKobo,
        method: result.refund.method,
        status: result.refund.status,
        requestedAt: result.refund.requestedAt,
        processedAt: result.refund.processedAt || null,
      },
    });
  } catch (error) {
    respondError(response, error);
  }
});

router.post("/:issueId/refund/bank-details", adminPaymentActionLimiter, async (request, response) => {
  const accountNumber = typeof request.body?.accountNumber === "string" ? request.body.accountNumber.trim() : "";
  const bankId = typeof request.body?.bankId === "string" ? request.body.bankId.trim() : "";
  if (!/^\d{10}$/.test(accountNumber) || !/^[A-Za-z0-9_-]{1,30}$/.test(bankId)) {
    response.status(400).json({ error: "Enter a valid 10-digit account number and Paystack bank ID." });
    return;
  }
  if (!mongoose.isValidObjectId(request.params.issueId)) {
    response.status(404).json({ error: "Payment issue not found." });
    return;
  }
  try {
    const refund = await submitRefundBankDetails({
      issueId: request.params.issueId,
      adminId: request.user._id,
      accountNumber,
      bankId,
    });
    const [populatedIssue, latestRefund] = await Promise.all([
      PaymentIssue.findById(request.params.issueId)
        .populate({ path: "userId", select: "name email" })
        .populate({ path: "paymentId", select: "reference kind status amountKobo baseAmountKobo processingFeeKobo currency channel createdAt verifiedAt" })
        .lean(),
      Refund.findOne({ issueId: request.params.issueId }).lean(),
    ]);
    response.status(200).json({
      issue: serializeIssue(populatedIssue, latestRefund),
      refund: {
        reference: refund.reference,
        providerReference: refund.providerReference,
        amountKobo: refund.amountKobo,
        method: refund.method,
        status: refund.status,
        requestedAt: refund.requestedAt,
        processedAt: refund.processedAt || null,
      },
    });
  } catch (error) {
    respondError(response, error);
  }
});

export default router;
