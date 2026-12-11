import { Router } from "express";
import mongoose from "mongoose";
import Complaint from "../models/Complaint.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import Refund from "../models/Refund.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Service from "../models/Service.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import { requireAuth } from "../middleware/require-auth.js";
import { ensureServiceCatalog, serializeService } from "../services/service-catalog.js";
import { normalizeEditableRequestDetails } from "../utils/service-request-details.js";

const router = Router();

router.get("/", requireAuth, async (request, response) => {
  const userId = request.user._id;
  await ensureServiceCatalog();
  const [wallet, transactions, requests, complaints, notifications, services, paymentTotalsByKind] = await Promise.all([
    Wallet.findOneAndUpdate(
      { userId },
      { $setOnInsert: { balanceKobo: 0 } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ),
    WalletTransaction.find({ userId }).sort({ createdAt: -1 }).limit(100).lean(),
    ServiceRequest.find({ userId }).sort({ createdAt: -1 }).lean(),
    Complaint.find({ userId }).sort({ createdAt: -1 }).lean(),
    Notification.find({ userId }).sort({ createdAt: -1 }).limit(100).lean(),
    Service.find().sort({ serviceId: 1 }).lean(),
    Payment.aggregate([
      {
        $match: {
          userId,
          status: "success",
          kind: { $in: ["wallet_funding", "service_payment"] },
        },
      },
      { $group: { _id: "$kind", totalKobo: { $sum: "$baseAmountKobo" } } },
    ]),
  ]);
  const paymentTotals = new Map(
    paymentTotalsByKind.map(({ _id, totalKobo }) => [_id, totalKobo]),
  );

  response.status(200).json({
    summary: {
      totalAddedKobo: paymentTotals.get("wallet_funding") || 0,
      totalSpentKobo: paymentTotals.get("service_payment") || 0,
    },
    wallet: {
      balanceKobo: wallet.balanceKobo,
      transactions: transactions.map((transaction) => ({
        id: transaction._id,
        reference: transaction.reference,
        description: transaction.description,
        amountKobo: transaction.amountKobo,
        processingFeeKobo: transaction.processingFeeKobo,
        method: transaction.paymentMethod,
        createdAt: transaction.createdAt,
      })),
    },
    requests: requests.map((serviceRequest) => ({
      id: serviceRequest.publicId,
      service: serviceRequest.service,
      date: serviceRequest.createdAt,
      amountKobo: serviceRequest.amountKobo,
      status: serviceRequest.status,
      remark: serviceRequest.adminRemark || "",
      paymentMethod: serviceRequest.paymentMethod,
      details: serviceRequest.details,
    })),
    documents: requests
      .filter((serviceRequest) => serviceRequest.completedDocument?.fileName)
      .map((serviceRequest) => ({
        id: serviceRequest.publicId,
        name: serviceRequest.service,
        ref: serviceRequest.publicId,
        fileName: serviceRequest.completedDocument.fileName,
        date: serviceRequest.updatedAt,
      })),
    notifications: notifications.map((notification) => ({
      id: notification._id,
      type: notification.type,
      title: notification.title,
      text: notification.text,
      read: notification.read,
      createdAt: notification.createdAt,
    })),
    services: services.map(serializeService),
    complaints: complaints.map((complaint) => ({
      id: complaint._id,
      requestId: complaint.requestRef,
      service: complaint.service,
      category: complaint.category,
      message: complaint.message,
      date: complaint.createdAt,
      status: complaint.status,
    })),
  });
});

router.get("/notifications", requireAuth, async (request, response) => {
  const notifications = await Notification.find({ userId: request.user._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  response.status(200).json({
    notifications: notifications.map((notification) => ({
      id: notification._id,
      type: notification.type,
      title: notification.title,
      text: notification.text,
      read: notification.read,
      createdAt: notification.createdAt,
    })),
  });
});

router.patch("/requests/:publicId", requireAuth, async (request, response) => {
  const serviceRequest = await ServiceRequest.findOne({
    publicId: request.params.publicId,
    userId: request.user._id,
  }).select("status details");

  if (!serviceRequest) {
    response.status(404).json({ error: "The service request could not be found." });
    return;
  }
  if (serviceRequest.status !== "In Progress") {
    response.status(409).json({ error: "Only requests that are still in progress can be edited." });
    return;
  }

  const details = normalizeEditableRequestDetails(request.body?.details, serviceRequest.details);
  if (!details) {
    response.status(400).json({ error: "Edit the existing request fields with valid values." });
    return;
  }

  const updatedRequest = await ServiceRequest.findOneAndUpdate(
    {
      publicId: request.params.publicId,
      userId: request.user._id,
      status: "In Progress",
    },
    { $set: { details } },
    { new: true, runValidators: true },
  );
  if (!updatedRequest) {
    response.status(409).json({ error: "This request was updated by an admin and can no longer be edited." });
    return;
  }

  response.status(200).json({
    request: {
      id: updatedRequest.publicId,
      status: updatedRequest.status,
      details: updatedRequest.details,
    },
  });
});

router.post("/requests/:publicId/cancel", requireAuth, async (request, response) => {
  const session = await mongoose.startSession();
  let result;
  let failure;

  try {
    await session.withTransaction(async () => {
      result = undefined;
      failure = undefined;
      const serviceRequest = await ServiceRequest.findOne({
        publicId: request.params.publicId,
        userId: request.user._id,
      }).session(session);

      if (!serviceRequest) {
        failure = { status: 404, error: "The service request could not be found." };
        return;
      }
      if (serviceRequest.status !== "In Progress" || serviceRequest.refundPending) {
        failure = { status: 409, error: "Only requests that are still in progress can be cancelled." };
        return;
      }

      const originalPayment = await Payment.findOne({
        _id: serviceRequest.paymentId,
        userId: request.user._id,
        kind: "service_payment",
        status: "success",
      }).session(session);
      if (!originalPayment || originalPayment.status !== "success") {
        failure = { status: 409, error: "The original payment is not available for a wallet refund." };
        return;
      }

      const cancelledRequest = await ServiceRequest.findOneAndUpdate(
        { _id: serviceRequest._id, status: "In Progress" },
        { $set: { status: "Cancelled" } },
        { new: true, session },
      );
      if (!cancelledRequest) {
        failure = { status: 409, error: "This request was updated by an admin and can no longer be cancelled." };
        return;
      }

      const createdAt = new Date();
      const reference = `REFUND-${serviceRequest.publicId}`;
      const [refundPayment] = await Payment.create([{
        userId: request.user._id,
        customerEmail: request.user.email,
        reference,
        kind: "service_refund",
        amountKobo: serviceRequest.amountKobo,
        baseAmountKobo: serviceRequest.amountKobo,
        processingFeeKobo: 0,
        currency: "NGN",
        status: "success",
        serviceId: serviceRequest.serviceId,
        serviceTitle: serviceRequest.service,
        details: { requestId: serviceRequest.publicId },
        verifiedAt: createdAt,
      }], { session });

      const [refundRecord] = await Refund.create([{
        originalPaymentId: originalPayment._id,
        reference,
        userId: request.user._id,
        amountKobo: serviceRequest.amountKobo,
        currency: originalPayment.currency,
        method: "wallet",
        status: "processed",
        reason: "Student cancelled an eligible in-progress service request.",
        processedAt: createdAt,
      }], { session });

      const wallet = await Wallet.findOneAndUpdate(
        { userId: request.user._id },
        { $inc: { balanceKobo: serviceRequest.amountKobo } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session },
      );

      const [refundTransaction] = await WalletTransaction.create([{
        userId: request.user._id,
        paymentId: refundPayment._id,
        reference,
        kind: "service_refund",
        description: `Refund for ${serviceRequest.service} request ${serviceRequest.publicId}`,
        amountKobo: serviceRequest.amountKobo,
        processingFeeKobo: 0,
        paymentMethod: "EduBridge Wallet",
      }], { session });

      originalPayment.status = "refunded";
      await originalPayment.save({ session });
      cancelledRequest.refundPaymentId = refundPayment._id;
      cancelledRequest.refundId = refundRecord._id;
      await cancelledRequest.save({ session });

      const [notification] = await Notification.create([{
        userId: request.user._id,
        type: "service_update",
        title: "Request cancelled and refunded",
        text: `${serviceRequest.service} was cancelled. ₦${(serviceRequest.amountKobo / 100).toLocaleString("en-NG")} has been credited to your EduBridge Wallet.`,
      }], { session });

      result = {
        request: { id: serviceRequest.publicId, status: cancelledRequest.status },
        balanceKobo: wallet.balanceKobo,
        refund: {
          id: refundTransaction._id,
          reference: refundTransaction.reference,
          description: refundTransaction.description,
          amountKobo: refundTransaction.amountKobo,
          processingFeeKobo: refundTransaction.processingFeeKobo,
          method: refundTransaction.paymentMethod,
          createdAt: refundTransaction.createdAt,
        },
        notification: {
          id: notification._id,
          title: notification.title,
          text: notification.text,
          read: notification.read,
          createdAt: notification.createdAt,
        },
      };
    });
  } finally {
    await session.endSession();
  }

  if (failure) {
    response.status(failure.status).json({ error: failure.error });
    return;
  }
  response.status(200).json(result);
});

router.patch("/notifications/read-all", requireAuth, async (request, response) => {
  const result = await Notification.updateMany(
    { userId: request.user._id, read: false },
    { $set: { read: true } },
  );
  response.status(200).json({ updated: result.modifiedCount });
});

router.get("/requests/:publicId/document", requireAuth, async (request, response) => {
  const serviceRequest = await ServiceRequest.findOne({
    publicId: request.params.publicId,
    userId: request.user._id,
    status: "Completed",
  }).select("+completedDocument.data");

  if (!serviceRequest?.completedDocument?.data) {
    response.status(404).json({ error: "No completed document is available for this request." });
    return;
  }

  const fileName = serviceRequest.completedDocument.fileName.replace(/["\\\r\n]/g, "_");
  response
    .set("Content-Type", serviceRequest.completedDocument.contentType)
    .set("Content-Disposition", `attachment; filename="${fileName}"`)
    .set("X-Content-Type-Options", "nosniff")
    .send(serviceRequest.completedDocument.data);
});

router.post("/:requestId/complaints", requireAuth, async (request, response) => {
  const { category, message } = request.body || {};
  const normalizedCategory = typeof category === "string" ? category.trim() : "";
  const normalizedMessage = typeof message === "string" ? message.trim() : "";

  if (!normalizedCategory || normalizedCategory.length > 80) {
    response.status(400).json({ error: "Choose a valid complaint category." });
    return;
  }
  if (!normalizedMessage || normalizedMessage.length > 2000) {
    response.status(400).json({ error: "Enter a complaint between 1 and 2000 characters." });
    return;
  }

  const serviceRequest = await ServiceRequest.findOne({
    publicId: request.params.requestId,
    userId: request.user._id,
  });
  if (!serviceRequest) {
    response.status(404).json({ error: "The service request could not be found." });
    return;
  }

  const session = await mongoose.startSession();
  let complaint;
  let notification;
  try {
    await session.withTransaction(async () => {
      const [createdComplaint] = await Complaint.create([{
        userId: request.user._id,
        requestId: serviceRequest._id,
        requestRef: serviceRequest.publicId,
        service: serviceRequest.service,
        category: normalizedCategory,
        message: normalizedMessage,
      }], { session });
      complaint = createdComplaint;
      const [createdNotification] = await Notification.create([{
        userId: request.user._id,
        type: "complaint",
        title: "Complaint received",
        text: `Your complaint about ${serviceRequest.service} was received.`,
      }], { session });
      notification = createdNotification;
    });
  } finally {
    await session.endSession();
  }

  response.status(201).json({
    id: complaint._id,
    requestId: complaint.requestRef,
    service: complaint.service,
    category: complaint.category,
    message: complaint.message,
    date: complaint.createdAt,
    status: complaint.status,
    notification: {
      id: notification._id,
      title: notification.title,
      text: notification.text,
      read: notification.read,
      createdAt: notification.createdAt,
    },
  });
});

export default router;
