import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { env } from "../config/env.js";
import { requireAuth } from "../middleware/require-auth.js";
import Notification from "../models/Notification.js";
import Payment from "../models/Payment.js";
import Service from "../models/Service.js";
import ServiceRequest from "../models/ServiceRequest.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import { serviceDefinitions } from "../config/services.js";
import { ensureServiceCatalog } from "../services/service-catalog.js";
import { notifyAdminsOfPaidServiceRequest } from "../services/admin-service-email.js";
import {
  initializePaystackPayment,
  newPaymentReference,
  PaymentError,
  verifyPaystackPayment,
  verifyPaystackWebhookSignature,
} from "../services/paystack.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

function parseDetails(input) {
  let details = input;
  if (typeof details === "string") {
    try {
      details = JSON.parse(details);
    } catch {
      return { error: "Service details must be valid JSON." };
    }
  }

  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return { error: "Service details are required." };
  }

  const serialized = JSON.stringify(details);
  if (Buffer.byteLength(serialized) > 50000) {
    return { error: "Service details exceed the allowed size." };
  }

  return { details: JSON.parse(serialized) };
}

function validAttachment(file) {
  if (!file) return false;
  const buffer = file.buffer;
  const type = file.mimetype;
  if (type === "application/pdf") return buffer.subarray(0, 5).toString() === "%PDF-";
  if (type === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (type === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  }
  return false;
}

function publicAttachment(file) {
  if (!file) return undefined;
  return {
    fileName: file.originalname.replace(/[\\/]/g, "_").slice(0, 180),
    contentType: file.mimetype,
    data: file.buffer,
  };
}

async function servicePayload(serviceId, detailsInput, file) {
  const definition = serviceDefinitions.find((item) => item.serviceId === serviceId);
  if (!definition) return { error: "Choose an available EduBridge service." };

  await ensureServiceCatalog();
  const configuredService = await Service.findOne({ serviceId, enabled: true });
  if (!configuredService || !Number.isSafeInteger(configuredService.priceKobo)) {
    return { error: "This service is not available until an admin sets its price.", status: 409 };
  }

  const parsed = parseDetails(detailsInput);
  if (parsed.error) return parsed;
  if (definition.requiresAttachment && !file) {
    return { error: "Upload the required result file before continuing." };
  }
  if (file && !validAttachment(file)) {
    return { error: "Upload a valid PDF, JPG, JPEG, or PNG file." };
  }

  delete parsed.details.resultFile;
  return {
    service: { ...definition, amountKobo: configuredService.priceKobo },
    details: parsed.details,
    attachment: publicAttachment(file),
  };
}

function callbackUrl(request) {
  const origin = request.get("origin");
  if (!origin || !env.clientOrigins.includes(origin)) return null;
  return new URL("/dashboard", origin).toString();
}

function createRequestId() {
  return `EB-${newPaymentReference("").replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}

function formatNaira(amountKobo) {
  return `₦${(amountKobo / 100).toLocaleString("en-NG")}`;
}

async function fulfillPaidPayment(paymentId, gatewayData) {
  const session = await mongoose.startSession();
  let result;
  let createdServiceRequest;

  try {
    await session.withTransaction(async () => {
      const payment = await Payment.findById(paymentId)
        .select("+attachment.data")
        .session(session);
      if (!payment) throw new PaymentError("Payment record was not found.", 404);
      if (payment.status === "success") {
        result = payment;
        return;
      }
      if (payment.status !== "pending") {
        throw new PaymentError("This payment cannot be completed.", 409);
      }

      if (payment.kind === "wallet_funding") {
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
        }], { session });
        await Notification.create([{
          userId: payment.userId,
          type: "wallet_funding",
          title: "Wallet funded",
          text: `${formatNaira(payment.baseAmountKobo)} has been added to your EduBridge Wallet.`,
        }], { session });
      } else {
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

      payment.status = "success";
      payment.channel = gatewayData.channel || "";
      payment.verifiedAt = new Date();
      payment.attachment = undefined;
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

async function applyVerifiedPayment(reference, gatewayData) {
  const payment = await Payment.findOne({ reference });
  if (!payment) throw new PaymentError("Payment reference was not found.", 404);
  if (payment.status === "success") return { status: "success" };
  if (gatewayData.reference !== payment.reference) {
    throw new PaymentError("Payment reference did not match.");
  }
  if (gatewayData.amount !== payment.amountKobo || gatewayData.currency !== "NGN") {
    throw new PaymentError("Payment amount or currency did not match.");
  }
  if (
    gatewayData.customer?.email &&
    gatewayData.customer.email.toLowerCase() !== payment.customerEmail
  ) {
    throw new PaymentError("The payment email did not match the account.");
  }
  if (gatewayData.status !== "success") {
    if (gatewayData.status === "failed") {
      await Payment.updateOne({ _id: payment._id, status: "pending" }, { $set: { status: "failed" } });
      return { status: "failed" };
    }
    return { status: "pending" };
  }

  await fulfillPaidPayment(payment._id, gatewayData);
  return { status: "success" };
}

function respondPaymentError(response, error) {
  if (error instanceof PaymentError) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  console.error("Payment operation failed:", error);
  response.status(502).json({ error: "The payment could not be completed. Please try again." });
}

router.post("/initialize", requireAuth, paymentLimiter, upload.single("attachment"), async (request, response) => {
  try {
    const { kind } = request.body || {};
    let amountKobo;
    let baseAmountKobo;
    let processingFeeKobo = 0;
    let serviceId;
    let service;
    let details = {};
    let attachment;

    if (kind === "wallet_funding") {
      const amountNaira = Number(request.body.amountNaira);
      if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || !Number.isSafeInteger(amountNaira * 102)) {
        response.status(400).json({ error: "Enter a whole-naira amount of at least ₦100." });
        return;
      }
      baseAmountKobo = amountNaira * 100;
      processingFeeKobo = amountNaira * 2;
      amountKobo = baseAmountKobo + processingFeeKobo;
    } else if (kind === "service_payment") {
      serviceId = request.body.serviceId;
      const parsed = await servicePayload(serviceId, request.body.details, request.file);
      if (parsed.error) {
        response.status(parsed.status || 400).json({ error: parsed.error });
        return;
      }
      ({ service, details, attachment } = parsed);
      amountKobo = service.amountKobo;
      baseAmountKobo = service.amountKobo;
    } else {
      response.status(400).json({ error: "Choose a supported payment type." });
      return;
    }

    const redirectUrl = callbackUrl(request);
    if (!redirectUrl) {
      response.status(400).json({ error: "The payment origin is not allowed." });
      return;
    }

    const reference = newPaymentReference();
    const payment = await Payment.create({
      userId: request.user._id,
      customerEmail: request.user.email,
      reference,
      kind,
      amountKobo,
      baseAmountKobo,
      processingFeeKobo,
      serviceId,
      serviceTitle: service?.title,
      details,
      attachment,
    });

    try {
      const checkout = await initializePaystackPayment({
        email: request.user.email,
        reference,
        amountKobo,
        callbackUrl: redirectUrl,
        metadata: { paymentId: payment.id, userId: request.user.id, kind },
      });
      payment.authorizationUrl = checkout.authorizationUrl;
      await payment.save();
      response.status(201).json({
        reference,
        authorizationUrl: checkout.authorizationUrl,
        baseAmountKobo,
        processingFeeKobo,
        amountKobo,
      });
    } catch (error) {
      await Payment.updateOne({ _id: payment._id, status: "pending" }, { $set: { status: "failed" } });
      respondPaymentError(response, error);
    }
  } catch (error) {
    respondPaymentError(response, error);
  }
});

router.post("/wallet/service-payment", requireAuth, paymentLimiter, upload.single("attachment"), async (request, response) => {
  try {
    const { serviceId } = request.body || {};
    const parsed = await servicePayload(serviceId, request.body?.details, request.file);
    if (parsed.error) {
      response.status(parsed.status || 400).json({ error: parsed.error });
      return;
    }

    const reference = newPaymentReference("WALLET");
    const session = await mongoose.startSession();
    let serviceRequest;
    let updatedWallet;

    try {
      await session.withTransaction(async () => {
        const payment = await Payment.create([{
          userId: request.user._id,
          customerEmail: request.user.email,
          reference,
          kind: "service_payment",
          amountKobo: parsed.service.amountKobo,
          baseAmountKobo: parsed.service.amountKobo,
          processingFeeKobo: 0,
          currency: "NGN",
          status: "success",
          serviceId,
          serviceTitle: parsed.service.title,
          details: parsed.details,
          verifiedAt: new Date(),
        }], { session });

        updatedWallet = await Wallet.findOneAndUpdate(
          { userId: request.user._id, balanceKobo: { $gte: parsed.service.amountKobo } },
          { $inc: { balanceKobo: -parsed.service.amountKobo } },
          { new: true, session },
        );
        if (!updatedWallet) {
          throw new PaymentError("Your wallet balance is not enough for this service.", 409);
        }

        await WalletTransaction.create([{
          userId: request.user._id,
          paymentId: payment[0]._id,
          reference,
          kind: "service_payment",
          description: `${parsed.service.title} payment`,
          amountKobo: -parsed.service.amountKobo,
          processingFeeKobo: 0,
          paymentMethod: "EduBridge Wallet",
        }], { session });

        const created = await ServiceRequest.create([{
          publicId: createRequestId(),
          userId: request.user._id,
          paymentId: payment[0]._id,
          serviceId,
          service: parsed.service.title,
          details: parsed.details,
          amountKobo: parsed.service.amountKobo,
          status: "In Progress",
          paymentMethod: "EduBridge Wallet",
          attachment: parsed.attachment,
        }], { session });
        serviceRequest = created[0];
        await Notification.create([{
          userId: request.user._id,
          type: "service_request",
          title: "Service request submitted",
          text: `Your payment for ${parsed.service.title} was confirmed and your request is in progress.`,
        }], { session });
      });
    } finally {
      await session.endSession();
    }

    notifyAdminsOfPaidServiceRequest(serviceRequest);

    response.status(201).json({
      request: {
        id: serviceRequest.publicId,
        service: serviceRequest.service,
        status: serviceRequest.status,
        amountKobo: serviceRequest.amountKobo,
      },
      balanceKobo: updatedWallet.balanceKobo,
    });
  } catch (error) {
    respondPaymentError(response, error);
  }
});

router.post("/verify", requireAuth, paymentLimiter, async (request, response) => {
  const reference = typeof request.body?.reference === "string" ? request.body.reference.trim() : "";
  if (!reference || reference.length > 100) {
    response.status(400).json({ error: "A valid payment reference is required." });
    return;
  }

  try {
    const payment = await Payment.findOne({ reference, userId: request.user._id });
    if (!payment) {
      response.status(404).json({ error: "Payment reference was not found for this account." });
      return;
    }
    if (payment.status === "success") {
      response.status(200).json({ status: "success" });
      return;
    }
    if (payment.status === "failed") {
      response.status(200).json({ status: "failed" });
      return;
    }

    const gatewayData = await verifyPaystackPayment(reference);
    const result = await applyVerifiedPayment(reference, gatewayData);
    response.status(200).json(result);
  } catch (error) {
    respondPaymentError(response, error);
  }
});

router.post("/webhook", async (request, response) => {
  try {
    if (!verifyPaystackWebhookSignature(request.rawBody, request.get("x-paystack-signature"))) {
      response.status(401).json({ error: "Invalid webhook signature." });
      return;
    }
  } catch (error) {
    respondPaymentError(response, error);
    return;
  }

  if (request.body?.event !== "charge.success") {
    response.status(200).json({ received: true });
    return;
  }

  const reference = request.body?.data?.reference;
  if (typeof reference !== "string" || !reference) {
    response.status(400).json({ error: "Webhook is missing a payment reference." });
    return;
  }

  try {
    const payment = await Payment.findOne({ reference });
    if (!payment || payment.status === "success") {
      response.status(200).json({ received: true });
      return;
    }
    const gatewayData = await verifyPaystackPayment(reference);
    await applyVerifiedPayment(reference, gatewayData);
    response.status(200).json({ received: true });
  } catch (error) {
    respondPaymentError(response, error);
  }
});

export default router;
