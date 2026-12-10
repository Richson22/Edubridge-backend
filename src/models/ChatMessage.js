import mongoose from "mongoose";

const chatMessageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    senderRole: { type: String, enum: ["student", "admin"], required: true },
    message: { type: String, required: true, maxlength: 2000 },
    readByStudent: { type: Boolean, default: false },
    readByAdmin: { type: Boolean, default: false },
    deliveredToAdminAt: { type: Date, default: null },
    deliveredToStudentAt: { type: Date, default: null },
  },
  { timestamps: true },
);

chatMessageSchema.index({ conversationId: 1, createdAt: 1 });
chatMessageSchema.index({ senderRole: 1, readByAdmin: 1, conversationId: 1 });
chatMessageSchema.index({ senderRole: 1, deliveredToAdminAt: 1, conversationId: 1 });
chatMessageSchema.index({ senderRole: 1, deliveredToStudentAt: 1, conversationId: 1 });

const ChatMessage = mongoose.model("ChatMessage", chatMessageSchema);

export default ChatMessage;
