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
      enum: ["funding", "service_payment", "service_refund"],
      required: true,
    },
    description: { type: String, required: true },
    amountKobo: { type: Number, required: true },
    processingFeeKobo: { type: Number, required: true, default: 0, min: 0 },
    paymentMethod: { type: String, required: true },
  },
  { timestamps: true },
);

const WalletTransaction = mongoose.model("WalletTransaction", walletTransactionSchema);

export default WalletTransaction;
