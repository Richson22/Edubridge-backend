import mongoose from "mongoose";

const refundSchema = new mongoose.Schema(
  {
    originalPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      required: true,
      unique: true,
    },
    issueId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaymentIssue",
      default: null,
      index: true,
    },
    reference: { type: String, required: true, unique: true },
    providerReference: { type: String, default: "" },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    amountKobo: { type: Number, required: true, min: 1 },
    currency: { type: String, required: true, default: "NGN" },
    method: { type: String, enum: ["paystack", "wallet"], required: true },
    status: {
      type: String,
      enum: ["pending", "processing", "needs-attention", "failed", "processed"],
      required: true,
      default: "pending",
      index: true,
    },
    reason: { type: String, required: true, maxlength: 1000 },
    failureReason: { type: String, default: "", maxlength: 500 },
    walletDebitKobo: { type: Number, default: 0, min: 0 },
    walletDebitPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: "Payment" },
    walletDebitReversed: { type: Boolean, default: false },
    bankDetailsSubmittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    bankDetailsSubmittedAt: Date,
    requestedAt: { type: Date, required: true, default: Date.now },
    processedAt: Date,
    providerUpdatedAt: Date,
  },
  { timestamps: true },
);

const Refund = mongoose.model("Refund", refundSchema);

export default Refund;
