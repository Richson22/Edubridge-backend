import { Router } from "express";
import mongoose from "mongoose";
import multer from "multer";
import { requireAuth, requireRole } from "../middleware/require-auth.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Service from "../models/Service.js";
import User from "../models/User.js";
import { normalizeAdminRemark } from "../utils/admin-remark.js";
import { ensureServiceCatalog, serializeService } from "../services/service-catalog.js";

const router = Router();
router.use(requireAuth, requireRole("admin"));
const uploadDocument = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

function isValidDocument(file) {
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

function serializeOrder(order) {
  return {
    id: order.publicId,
    studentId: order.userId?._id?.toString() || "",
    studentName: order.userId?.name || "Unknown",
    studentEmail: order.userId?.email || "",
    studentPhone: order.userId?.phone || "",
    service: order.service,
    date: order.createdAt,
    amount: order.amountKobo / 100,
    status: order.status,
    remark: order.adminRemark || "",
    file: order.completedDocument?.fileName || "",
    details: order.details || {},
  };
}

function serializePayment(payment) {
  const isServiceRefund = payment.kind === "service_refund";
  const isWalletPayment = payment.reference.startsWith("WALLET-");
  return {
    id: payment.reference,
    reference: payment.reference,
    studentId: payment.userId?._id?.toString() || "",
    studentName: payment.userId?.name || "Unknown",
    description: isServiceRefund
      ? `Service cancellation refund: ${payment.serviceTitle || "Service request"}`
      : payment.kind === "wallet_funding" ? "Wallet funding" : payment.serviceTitle || "Service payment",
    date: payment.createdAt,
    amount: payment.amountKobo / 100,
    processingFee: payment.processingFeeKobo / 100,
    method: isServiceRefund || isWalletPayment ? "EduBridge Wallet" : "Paystack",
    status: isServiceRefund
      ? "Credited"
      : payment.status === "refunded"
        ? "Refunded"
        : payment.status === "success" ? "Paid" : payment.status === "failed" ? "Failed" : "Pending",
  };
}

router.get("/dashboard", async (_request, response) => {
  await ensureServiceCatalog();
  const [students, orders, payments, services] = await Promise.all([
    User.find({ role: "student" }).select("name email phone active createdAt").sort({ createdAt: -1 }).lean(),
    ServiceRequest.find()
      .populate({ path: "userId", select: "name email phone" })
      .sort({ createdAt: -1 })
      .lean(),
    Payment.find()
      .populate({ path: "userId", select: "name" })
      .sort({ createdAt: -1 })
      .lean(),
    Service.find().sort({ serviceId: 1 }).lean(),
  ]);
  const today = new Date();
  const revenueByDay = Array.from({ length: 7 }, (_value, index) => {
    const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 6 + index));
    const nextDate = new Date(date);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    const amountKobo = payments
      .filter((payment) =>
        payment.status === "success" &&
        payment.kind !== "service_refund" &&
        payment.createdAt >= date &&
        payment.createdAt < nextDate
      )
      .reduce((total, payment) => total + payment.amountKobo, 0);
    return {
      day: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(date),
      amount: amountKobo / 100,
    };
  });

  response.status(200).json({
    students: students.map((student) => ({
      id: student._id,
      name: student.name,
      email: student.email,
      phone: student.phone || "",
      joined: student.createdAt,
      active: student.active,
    })),
    orders: orders.map(serializeOrder),
    payments: payments.map(serializePayment),
    services: services.map(serializeService),
    revenueByDay,
  });
});

router.patch("/orders/:publicId", uploadDocument.single("document"), async (request, response) => {
  const serviceRequest = await ServiceRequest.findOne({ publicId: request.params.publicId });
  if (!serviceRequest) {
    response.status(404).json({ error: "Order not found." });
    return;
  }
  if (serviceRequest.status === "Cancelled") {
    response.status(409).json({ error: "Cancelled requests cannot be updated." });
    return;
  }

  const { status } = request.body || {};
  const remark = normalizeAdminRemark(request.body?.remark);
  const validStatuses = ["In Progress", "Completed", "Rejected"];
  if (status !== undefined && !validStatuses.includes(status)) {
    response.status(400).json({ error: "Choose a valid order status." });
    return;
  }
  if (remark === null) {
    response.status(400).json({ error: "Enter a remark of no more than 500 characters." });
    return;
  }
  if (request.file && !isValidDocument(request.file)) {
    response.status(400).json({ error: "Upload a valid PDF, JPG, JPEG, or PNG document." });
    return;
  }

  const session = await mongoose.startSession();
  let updatedRequest;
  let cancelledDuringUpdate = false;
  try {
    await session.withTransaction(async () => {
      cancelledDuringUpdate = false;
      const currentRequest = await ServiceRequest.findById(serviceRequest._id).session(session);
      if (!currentRequest) throw new Error("Order no longer exists.");
      if (currentRequest.status === "Cancelled") {
        cancelledDuringUpdate = true;
        return;
      }

      const previousStatus = currentRequest.status;
      const previousRemark = currentRequest.adminRemark || "";
      if (status) currentRequest.status = status;
      if (request.file) {
        currentRequest.completedDocument = {
          fileName: request.file.originalname.replace(/[\\/]/g, "_").slice(0, 180),
          contentType: request.file.mimetype,
          data: request.file.buffer,
        };
        currentRequest.status = "Completed";
      }
      if (currentRequest.status === "Completed" && remark !== undefined) {
        currentRequest.adminRemark = remark;
      } else if (previousStatus === "Completed" && currentRequest.status !== "Completed") {
        currentRequest.adminRemark = "";
      }
      const remarkChanged = (currentRequest.adminRemark || "") !== previousRemark;

      await currentRequest.save({ session });
      if (currentRequest.status !== previousStatus || request.file || remarkChanged) {
        const completed = currentRequest.status === "Completed";
        const remarkOnlyUpdate = currentRequest.status === previousStatus && !request.file && remarkChanged;
        const notificationTitle = remarkOnlyUpdate ? "Service remark updated" : completed ? "Service completed" : "Request updated";
        const notificationText = remarkOnlyUpdate
          ? currentRequest.adminRemark
            ? `Admin remark for ${currentRequest.service}: ${currentRequest.adminRemark}`
            : `The admin removed the remark for ${currentRequest.service}.`
          : completed
            ? `Your ${currentRequest.service} request is complete${request.file ? " and your document is ready to download." : "."}${currentRequest.adminRemark ? ` Admin remark: ${currentRequest.adminRemark}` : ""}`
            : `Your ${currentRequest.service} request is now ${currentRequest.status}.`;
        await Notification.create([{
          userId: currentRequest.userId,
          type: "service_update",
          title: notificationTitle,
          text: notificationText.slice(0, 500),
        }], { session });
      }
      updatedRequest = currentRequest;
    });
  } finally {
    await session.endSession();
  }
  if (cancelledDuringUpdate) {
    response.status(409).json({ error: "Cancelled requests cannot be updated." });
    return;
  }
  const populated = await ServiceRequest.findById(updatedRequest._id)
    .populate({ path: "userId", select: "name email phone" })
    .lean();
  response.status(200).json({ order: serializeOrder(populated) });
});

router.patch("/students/:studentId", async (request, response) => {
  const { active } = request.body || {};
  if (typeof active !== "boolean") {
    response.status(400).json({ error: "Student availability must be true or false." });
    return;
  }
  const student = await User.findOneAndUpdate(
    { _id: request.params.studentId, role: "student" },
    { $set: { active } },
    { new: true },
  ).select("name email phone active createdAt");
  if (!student) {
    response.status(404).json({ error: "Student not found." });
    return;
  }
  response.status(200).json({
    student: {
      id: student.id,
      name: student.name,
      email: student.email,
      phone: student.phone || "",
      active: student.active,
      joined: student.createdAt,
    },
  });
});

router.get("/services", async (_request, response) => {
  await ensureServiceCatalog();
  const services = await Service.find().sort({ serviceId: 1 }).lean();
  response.status(200).json({ services: services.map(serializeService) });
});

router.patch("/services/:serviceId", async (request, response) => {
  await ensureServiceCatalog();
  const service = await Service.findOne({ serviceId: request.params.serviceId });
  if (!service) {
    response.status(404).json({ error: "Service not found." });
    return;
  }

  const { priceNaira, enabled } = request.body || {};
  if (priceNaira !== undefined) {
    if (!Number.isSafeInteger(priceNaira) || priceNaira < 1) {
      response.status(400).json({ error: "Service price must be a whole Naira amount greater than zero." });
      return;
    }
    if (!Number.isSafeInteger(priceNaira * 100)) {
      response.status(400).json({ error: "Service price is too large." });
      return;
    }
    service.priceKobo = priceNaira * 100;
  }

  if (enabled !== undefined) {
    if (typeof enabled !== "boolean") {
      response.status(400).json({ error: "Service availability must be true or false." });
      return;
    }
    if (enabled && !Number.isSafeInteger(service.priceKobo)) {
      response.status(409).json({ error: "Set a service price before making it available." });
      return;
    }
    service.enabled = enabled;
  }

  await service.save();
  response.status(200).json({ service: serializeService(service) });
});

export default router;
