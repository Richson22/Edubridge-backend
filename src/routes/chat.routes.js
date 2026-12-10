import { Router } from "express";
import mongoose from "mongoose";
import ChatConversation from "../models/ChatConversation.js";
import ChatMessage from "../models/ChatMessage.js";
import chatMessageLimiter from "../middleware/chat-message-limiter.js";
import { requireAuth, requireRole } from "../middleware/require-auth.js";
import { normalizeChatMessage } from "../utils/chat-message.js";

const router = Router();
router.use(requireAuth, requireRole("student"));

async function findOrCreateConversation(userId) {
  try {
    return await ChatConversation.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return ChatConversation.findOne({ userId });
  }
}

function serializeMessage(message) {
  return {
    id: message._id,
    senderRole: message.senderRole,
    message: message.message,
    createdAt: message.createdAt,
    deliveredToAdminAt: message.deliveredToAdminAt || null,
    readByAdmin: message.readByAdmin,
    deliveredToStudentAt: message.deliveredToStudentAt || null,
    readByStudent: message.readByStudent,
  };
}

async function getMessages(conversationId) {
  await ChatMessage.updateMany(
    {
      conversationId,
      senderRole: "admin",
      $or: [{ readByStudent: false }, { deliveredToStudentAt: null }],
    },
    { $set: { readByStudent: true, deliveredToStudentAt: new Date() } },
  );
  const messages = await ChatMessage.find({ conversationId })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return messages.reverse().map(serializeMessage);
}

router.get("/", async (request, response) => {
  const conversation = await findOrCreateConversation(request.user._id);
  const messages = await getMessages(conversation._id);
  response.status(200).json({
    conversation: { id: conversation._id },
    messages,
  });
});

router.post("/presence", async (request, response) => {
  const conversation = await ChatConversation.findOne({ userId: request.user._id })
    .select("_id")
    .lean();
  if (conversation) {
    await ChatMessage.updateMany(
      {
        conversationId: conversation._id,
        senderRole: "admin",
        deliveredToStudentAt: null,
      },
      { $set: { deliveredToStudentAt: new Date() } },
    );
  }
  response.status(200).json({ active: true });
});

router.post("/messages", chatMessageLimiter, async (request, response) => {
  const message = normalizeChatMessage(request.body?.message);
  if (!message) {
    response.status(400).json({ error: "Enter a message between 1 and 2000 characters." });
    return;
  }

  const conversation = await findOrCreateConversation(request.user._id);
  const session = await mongoose.startSession();
  let createdMessage;
  try {
    await session.withTransaction(async () => {
      const [created] = await ChatMessage.create([{
        conversationId: conversation._id,
        senderId: request.user._id,
        senderRole: "student",
        message,
        readByStudent: true,
      }], { session });
      await ChatConversation.updateOne(
        { _id: conversation._id },
        {
          $set: {
            lastMessageAt: created.createdAt,
            lastMessageText: message,
            lastSenderRole: "student",
          },
        },
        { session },
      );
      createdMessage = created;
    });
  } finally {
    await session.endSession();
  }

  response.status(201).json({ message: serializeMessage(createdMessage) });
});

export default router;
