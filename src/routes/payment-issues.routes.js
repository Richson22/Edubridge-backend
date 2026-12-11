import { Router } from "express";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import multer from "multer";
import { requireAuth } from "../middleware/require-auth.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import PaymentIssue from "../models/PaymentIssue.js";

const router = Router();
const uploadReceipt = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
const issueSubmissionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});
const issueCategories = new Set([
  "account_debited_not_credited",
  "payment_successful_order_not_created",
  "payment_pending",
  "payment_deducted_failed",
  "other",
]);

function isValidReceipt(file) {
  if (!file) return false;
  const buffer = file.buffer;
  if (file.mimetype === "application/pdf") return buffer.subarray(0, 5).toString() === "%PDF-";
  if (file.mimetype === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (file.mimetype === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  }
  return false;
}

function serializeIssue(issue) {
  return {
    id: issue._id,
    paymentReference: issue.paymentReference,
    amountKobo: issue.amountKobo,
    paymentDate: issue.paymentDate,
    category: issue.category,
    description: issue.description,
    status: issue.status,
    adminResponse: issue.adminResponse,
    resolutionDetails: issue.resolutionDetails,
    hasReceipt: Boolean(issue.receipt?.fileName),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
  };
}

router.use(requireAuth);

router.get("/", async (request, response) => {
  const issues = await PaymentIssue.find({ userId: request.user._id })
    .sort({ createdAt: -1 })
    .lean();
  response.status(200).json({ issues: issues.map(serializeIssue) });
});

router.post("/", issueSubmissionLimiter, uploadReceipt.single("receipt"), async (request, response) => {
  const { paymentReference, amountNaira, paymentDate, category, description } = request.body || {};
  const reference = typeof paymentReference === "string" ? paymentReference.trim() : "";
  const amountText = typeof amountNaira === "string" ? amountNaira.trim() : "";
  const amountKobo = /^\d+(?:\.\d{1,2})?$/.test(amountText) ? Math.round(Number(amountText) * 100) : NaN;
  const date = typeof paymentDate === "string" ? new Date(paymentDate) : null;
  const normalizedDescription = typeof description === "string" ? description.trim() : "";

  if (!reference || reference.length > 100) {
    response.status(400).json({ error: "Enter a valid payment reference." });
    return;
  }
  if (!Number.isSafeInteger(amountKobo) || amountKobo < 1) {
    response.status(400).json({ error: "Enter the amount paid using up to two decimal places." });
    return;
  }
  if (!date || Number.isNaN(date.getTime()) || date.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    response.status(400).json({ error: "Enter a valid payment date." });
    return;
  }
  if (!issueCategories.has(category)) {
    response.status(400).json({ error: "Choose a valid payment issue category." });
    return;
  }
  if (!normalizedDescription || normalizedDescription.length > 2000) {
    response.status(400).json({ error: "Describe the payment issue in 1 to 2000 characters." });
    return;
  }
  if (request.file && !isValidReceipt(request.file)) {
    response.status(400).json({ error: "Upload a valid PDF, JPG, JPEG, or PNG receipt." });
    return;
  }

  const payment = await Payment.findOne({ reference });
  if (payment && !payment.userId.equals(request.user._id)) {
    response.status(400).json({ error: "This payment reference cannot be linked to your account." });
    return;
  }
  if (payment && payment.amountKobo !== amountKobo) {
    response.status(400).json({ error: "The amount does not match the recorded transaction." });
    return;
  }

  const session = await mongoose.startSession();
  let issue;
  try {
    await session.withTransaction(async () => {
      const [createdIssue] = await PaymentIssue.create([{
        userId: request.user._id,
        paymentId: payment?._id || null,
        paymentReference: reference,
        amountKobo,
        paymentDate: date,
        category,
        description: normalizedDescription,
        ...(request.file ? {
          receipt: {
            fileName: request.file.originalname.replace(/[\\/]/g, "_").slice(0, 180),
            contentType: request.file.mimetype,
            data: request.file.buffer,
          },
        } : {}),
      }], { session });
      issue = createdIssue;
      await Notification.create([{
        userId: request.user._id,
        type: "payment_issue",
        title: "Payment issue submitted",
        text: `Your report for payment ${reference} was submitted for review.`,
      }], { session });
    });
  } finally {
    await session.endSession();
  }
  response.status(201).json({ issue: serializeIssue(issue) });
});

export default router;
