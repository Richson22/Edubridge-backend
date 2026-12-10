import mongoose from "mongoose";

const chatConversationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    lastMessageAt: { type: Date, default: Date.now },
    lastMessageText: { type: String, default: "", maxlength: 2000 },
    lastSenderRole: { type: String, enum: ["student", "admin"] },
  },
  { timestamps: true },
);

const ChatConversation = mongoose.model("ChatConversation", chatConversationSchema);

export default ChatConversation;
