import { Router } from "express";
import mongoose from "mongoose";
import Complaint from "../models/Complaint.js";
import Notification from "../models/Notification.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Service from "../models/Service.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import { requireAuth } from "../middleware/require-auth.js";
import { ensureServiceCatalog, serializeService } from "../services/service-catalog.js";

const router = Router();

router.get("/", requireAuth, async (request, response) => {
  const userId = request.user._id;
  await ensureServiceCatalog();
  const [wallet, transactions, requests, complaints, notifications, services] = await Promise.all([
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
  ]);

  response.status(200).json({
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
