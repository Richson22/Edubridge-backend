import { Router } from "express";
import mongoose from "mongoose";
import ChatConversation from "../models/ChatConversation.js";
import ChatMessage from "../models/ChatMessage.js";
import chatMessageLimiter from "../middleware/chat-message-limiter.js";
import { requireAuth, requireRole } from "../middleware/require-auth.js";
import { normalizeChatMessage } from "../utils/chat-message.js";

const router = Router();
router.use(requireAuth, requireRole("admin"));

function validConversationId(id) {
  return typeof id === "string" && /^[a-f\d]{24}$/i.test(id);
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

router.post("/presence", async (_request, response) => {
  await ChatMessage.updateMany(
    { senderRole: "student", deliveredToAdminAt: null },
    { $set: { deliveredToAdminAt: new Date() } },
  );
  response.status(200).json({ active: true });
});

router.get("/conversations", async (_request, response) => {
  const conversations = await ChatConversation.find()
    .populate({ path: "userId", select: "name email" })
    .sort({ lastMessageAt: -1 })
    .limit(100)
    .lean();
  const conversationIds = conversations.map((conversation) => conversation._id);
  if (conversationIds.length) {
    await ChatMessage.updateMany(
      {
        conversationId: { $in: conversationIds },
        senderRole: "student",
        deliveredToAdminAt: null,
      },
      { $set: { deliveredToAdminAt: new Date() } },
    );
  }
  const unreadCounts = await ChatMessage.aggregate([
    {
      $match: {
        conversationId: { $in: conversationIds },
        senderRole: "student",
        readByAdmin: false,
      },
    },
    { $group: { _id: "$conversationId", count: { $sum: 1 } } },
  ]);
  const unreadByConversation = new Map(
    unreadCounts.map(({ _id, count }) => [_id.toString(), count]),
  );

  response.status(200).json({
    conversations: conversations.map((conversation) => ({
      id: conversation._id,
      student: conversation.userId
        ? { id: conversation.userId._id, name: conversation.userId.name, email: conversation.userId.email }
        : { id: "", name: "Deleted student", email: "" },
      lastMessageAt: conversation.lastMessageAt,
      lastMessageText: conversation.lastMessageText,
      lastSenderRole: conversation.lastSenderRole,
      unreadCount: unreadByConversation.get(conversation._id.toString()) || 0,
    })),
  });
});

router.get("/conversations/:conversationId/messages", async (request, response) => {
  if (!validConversationId(request.params.conversationId)) {
    response.status(400).json({ error: "Choose a valid conversation." });
    return;
  }

  const conversation = await ChatConversation.findById(request.params.conversationId);
  if (!conversation) {
    response.status(404).json({ error: "Conversation not found." });
    return;
  }

  await ChatMessage.updateMany(
    { conversationId: conversation._id, senderRole: "student", readByAdmin: false },
    { $set: { readByAdmin: true, deliveredToAdminAt: new Date() } },
  );
  const messages = await ChatMessage.find({ conversationId: conversation._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  response.status(200).json({ messages: messages.reverse().map(serializeMessage) });
});

router.post("/conversations/:conversationId/messages", chatMessageLimiter, async (request, response) => {
  if (!validConversationId(request.params.conversationId)) {
    response.status(400).json({ error: "Choose a valid conversation." });
    return;
  }
  const message = normalizeChatMessage(request.body?.message);
  if (!message) {
    response.status(400).json({ error: "Enter a message between 1 and 2000 characters." });
    return;
  }

  const conversation = await ChatConversation.findById(request.params.conversationId);
  if (!conversation) {
    response.status(404).json({ error: "Conversation not found." });
    return;
  }

  const session = await mongoose.startSession();
  let createdMessage;
  try {
    await session.withTransaction(async () => {
      const [created] = await ChatMessage.create([{
        conversationId: conversation._id,
        senderId: request.user._id,
        senderRole: "admin",
        message,
        readByAdmin: true,
      }], { session });
      await ChatConversation.updateOne(
        { _id: conversation._id },
        {
          $set: {
            lastMessageAt: created.createdAt,
            lastMessageText: message,
            lastSenderRole: "admin",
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
