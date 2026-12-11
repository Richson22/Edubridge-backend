import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    reference: { type: String, required: true, unique: true },
    customerEmail: { type: String, required: true },
    kind: {
      type: String,
      enum: ["wallet_funding", "service_payment", "service_refund", "wallet_adjustment"],
      required: true,
    },
    amountKobo: { type: Number, required: true, min: 1 },
    baseAmountKobo: { type: Number, required: true, min: 1 },
    processingFeeKobo: { type: Number, required: true, min: 0, default: 0 },
    currency: { type: String, required: true, default: "NGN" },
    status: {
      type: String,
      enum: ["pending", "success", "failed", "refunded"],
      default: "pending",
      index: true,
    },
    serviceId: String,
    serviceTitle: String,
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    attachment: {
      fileName: String,
      contentType: String,
      data: { type: Buffer, select: false },
    },
    authorizationUrl: String,
    channel: String,
    gatewayTransactionId: Number,
    verifiedAt: Date,
    reconciliationHistory: [{
      adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
      issueId: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentIssue" },
      reason: { type: String, required: true, maxlength: 1000 },
      verifiedAt: { type: Date, required: true },
      gatewayTransactionId: { type: String, default: "" },
      outcome: { type: String, enum: ["verified", "fulfilled", "pending", "failed"], required: true },
    }],
  },
  { timestamps: true },
);

const Payment = mongoose.model("Payment", paymentSchema);

export default Payment;
