import mongoose from "mongoose";

const serviceRequestSchema = new mongoose.Schema(
  {
    publicId: { type: String, required: true, unique: true },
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
    refundPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },
    refundPending: { type: Boolean, default: false },
    refundId: { type: mongoose.Schema.Types.ObjectId, ref: "Refund", default: null },
    serviceId: { type: String, required: true },
    service: { type: String, required: true },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    amountKobo: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["In Progress", "Completed", "Rejected", "Cancelled"],
      default: "In Progress",
    },
    adminRemark: { type: String, default: "", maxlength: 500 },
    paymentMethod: { type: String, required: true },
    attachment: {
      fileName: String,
      contentType: String,
      data: { type: Buffer, select: false },
    },
    completedDocument: {
      fileName: String,
      contentType: String,
      data: { type: Buffer, select: false },
    },
  },
  { timestamps: true },
);

const ServiceRequest = mongoose.model("ServiceRequest", serviceRequestSchema);

export default ServiceRequest;
