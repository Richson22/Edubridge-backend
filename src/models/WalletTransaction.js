import mongoose from "mongoose";

const walletTransactionSchema = new mongoose.Schema(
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
      required: true,
      unique: true,
    },
    reference: { type: String, required: true },
    kind: {
      type: String,
      enum: ["funding", "service_payment", "service_refund", "adjustment"],
      required: true,
    },
    description: { type: String, required: true },
    amountKobo: { type: Number, required: true },
    processingFeeKobo: { type: Number, required: true, default: 0, min: 0 },
    paymentMethod: { type: String, required: true },
    adjustedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    adjustmentReason: { type: String, maxlength: 1000 },
  },
  { timestamps: true },
);

const WalletTransaction = mongoose.model("WalletTransaction", walletTransactionSchema);

export default WalletTransaction;
