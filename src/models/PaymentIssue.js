import mongoose from "mongoose";

const paymentIssueSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    paymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
      index: true,
    },
    paymentReference: { type: String, required: true, trim: true, maxlength: 100, index: true },
    amountKobo: { type: Number, required: true, min: 1 },
    paymentDate: { type: Date, required: true },
    category: {
      type: String,
      enum: [
        "account_debited_not_credited",
        "payment_successful_order_not_created",
        "payment_pending",
        "payment_deducted_failed",
        "other",
      ],
      required: true,
    },
    description: { type: String, required: true, maxlength: 2000 },
    receipt: {
      fileName: String,
      contentType: String,
      data: { type: Buffer, select: false },
    },
    status: {
      type: String,
      enum: ["Submitted", "Under Review", "Payment Confirmed", "Resolved", "Rejected"],
      default: "Submitted",
      index: true,
    },
    internalNotes: [{
      adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
      note: { type: String, required: true, maxlength: 2000 },
      createdAt: { type: Date, required: true, default: Date.now },
    }],
    adminResponse: { type: String, default: "", maxlength: 2000 },
    resolutionDetails: { type: String, default: "", maxlength: 2000 },
    resolvedAt: Date,
    lastUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

paymentIssueSchema.index({ status: 1, createdAt: -1 });

const PaymentIssue = mongoose.model("PaymentIssue", paymentIssueSchema);

export default PaymentIssue;
