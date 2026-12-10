import mongoose from "mongoose";

const complaintSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    requestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ServiceRequest",
      required: true,
    },
    requestRef: { type: String, required: true },
    service: { type: String, required: true },
    category: { type: String, required: true, maxlength: 80 },
    message: { type: String, required: true, maxlength: 2000 },
    status: { type: String, required: true, default: "Received" },
  },
  { timestamps: true },
);

const Complaint = mongoose.model("Complaint", complaintSchema);

export default Complaint;
