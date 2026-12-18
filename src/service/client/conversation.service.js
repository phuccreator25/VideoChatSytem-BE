import { ObjectId } from "mongodb";
import { verifyActiveParticipant } from "../../helper/conversationAuth.js";
import { CONTACTS_REPOSITORY } from "../../repository/contacts.repository.js";
import { CONVERSATION_REPOSITORY } from "../../repository/conversation.repository.js";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../repository/conversationParticipant.repository.js";
import { MESSAGE_REPOSITORY } from "../../repository/message.repository.js";
import { USER_REPOSITORY } from "../../repository/user.repository.js";
import { client } from "../../config/database.js";
import { isUserOnline } from "../../sockets/socketStore.js";
import { INVITATION_REPOSITORY } from "../../repository/invitation.repository.js";
import {
  emitDeletePinMessages,
  emitPinMessages,
} from "../../sockets/emitters/messages.emitter.js";
import { BLOCK_REPOSITORY } from "../../repository/block.repository.js";
import { CONVERSATION_MODEL } from "../../models/conversation.model.js";

const onGetOrCreateConversation = async ({ currentUserId, userId }) => {
  if (!currentUserId || !userId)
    throw new Error("UserID or CurrentUserId are required");
  if (String(currentUserId) === String(userId)) {
    throw new Error("Cannot create conversation with yourself");
  }

  const conversation =
    await CONVERSATION_REPOSITORY.findConversationBetweenUser(
      currentUserId,
      userId,
    );

  if (conversation) return conversation;

  const newConversationData = {
    type: "direct",
    created_by: currentUserId,
    deletedBy: [],
    createdAt: new Date(),
  };

  const session = client.startSession();

  try {
    session.startTransaction();

    const newConversation = await CONVERSATION_REPOSITORY.createOne(
      newConversationData,
      session,
    );

    await CONVERSATION_PARTICIPANT_REPOSITORY.createOne(
      {
        conversationId: newConversation._id.toString(),
        userId: currentUserId,
      },
      session,
    );

    await CONVERSATION_PARTICIPANT_REPOSITORY.createOne(
      {
        conversationId: newConversation._id.toString(),
        userId: userId,
      },
      session,
    );

    await session.commitTransaction();
    return newConversation;
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

const onGetConversationById = async ({ conversationId, currentUserId }) => { // CHECK LÝ DO TRUY VẤN QUÁ LÂU
  if (!conversationId) throw new Error("Conversation ID is required");

  const [conversation, participants] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({ _id: new ObjectId(conversationId), status: "active" }),
    CONVERSATION_PARTICIPANT_REPOSITORY.find({
      conversationId: conversationId.toString(),
      leftAt: null,
    })
  ]);

  if (!conversation) throw new Error("Conversation not found");

  const currentParticipant = participants.find(p => String(p.userId) === String(currentUserId));
  if (!currentParticipant) {
    throw new Error("You are not a participant of this conversation");
  }

  const otherParticipant = participants.find(p => String(p.userId) !== String(currentUserId));
  const otherUserId = otherParticipant ? String(otherParticipant.userId) : null;

  const currentUserDeletedAt = currentParticipant.deletedAt || null;
  const targetLanguage = currentParticipant.targetLanguage || 'en';

  const hasPinnedMessages = conversation.pinnedMessages && conversation.pinnedMessages.length > 0;

  const [userData, contactData, messages, Invitation, pinMessages, block] = await Promise.all([
    USER_REPOSITORY.findById(otherUserId),
    CONTACTS_REPOSITORY.findContactItem(currentUserId, otherUserId),
    MESSAGE_REPOSITORY.findByConversationId(conversationId, currentUserId, {
      limit: 30,
      sort: { createdAt: -1 },
      participantDeletedAt: currentUserDeletedAt,
    }),
    INVITATION_REPOSITORY.findByFilter({
      status: "pending",
      $or: [
        {
          senderId: currentUserId,
          receiverId: otherUserId,
        },
        {
          senderId: otherUserId,
          receiverId: currentUserId,
        },
      ],
    }),
    hasPinnedMessages
      ? CONVERSATION_REPOSITORY.findManyPinMessages(conversationId, currentUserId)
      : Promise.resolve([]),
    BLOCK_REPOSITORY.findBlockStatusBetweenUsers(currentUserId, otherUserId),
  ]);

  if (!userData) {
    throw new Error("User not found");
  }

  return {
    conversation: {
      _id: conversation._id,
      type: conversation.type,
      status: conversation.status,
      lastMessageAt: conversation.lastMessageAt,
      lastMessageId: conversation.lastMessageId,
      block: {
        userId: otherUserId,
        isBlockedByMe: block.isBlockedByMe,
        isBlockedMe: block.isBlockedMe,
      },
      pinMessages,
      targetLanguage,
      background: conversation.background || null,
      uploadedBackgrounds: conversation.uploadedBackgrounds || [],
    },
    user: {
      userId: userData._id,
      avatar: userData.avatar,
      fullname: userData.fullname,
      nickname: contactData?.nickname || null,
      isOnline: isUserOnline(userData._id),
      lastSeenAt: userData.lastSeenAt || null,
      invitationId: Invitation?._id || null,
      relationStatus: contactData
        ? "none"
        : Invitation
          ? Invitation.senderId.toString() === currentUserId.toString()
            ? "sent"
            : "received"
          : "add",
    },
    messages: messages.reverse(),
  };
};

const onGetConversation = async ({ currentUserId }) => {
  if (!currentUserId) return;

  const conversations =
    await CONVERSATION_REPOSITORY.findListByUserId(currentUserId);

  return conversations || [];
};

export const onPinMessages = async ({
  conversationId,
  messageId,
  attachmentId = null,
  currentUserId,
}) => {
  if (!messageId) throw new Error("Not found message");
  if (!conversationId) throw new Error("Not found conversation");

  await verifyActiveParticipant(conversationId, currentUserId);

  const [message, conversation, otherUser] = await Promise.all([
    MESSAGE_REPOSITORY.findOne({
      _id: new ObjectId(messageId),
      deletedBy: { $nin: [currentUserId] },
      isRevoked: false,
    }),
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
      conversationId,
      userId: { $ne: currentUserId },
      leftAt: null,
    }),
  ]);

  if (!message) throw new Error("Not found message");
  if (!conversation) throw new Error("Not found conversation");

  if (otherUser) {
    const block = await BLOCK_REPOSITORY.findByBlock(
      currentUserId,
      otherUser.userId.toString(),
    );
    if (block?.status === "blocked") {
      throw new Error(
        "You are not allowed to perform this action. Please unblock the other person.",
      );
    }
  }

  const pinnedMessages = conversation.pinnedMessages || [];
  if (pinnedMessages.length >= 3) {
    throw new Error("The number of pinned messages has reached its limit.");
  }

  const isAlreadyPinned = pinnedMessages.some(
    (item) =>
      item.messageId.toString() === messageId.toString() &&
      (item.attachmentId ?? null) === (attachmentId ?? null),
  );

  if (isAlreadyPinned) {
    throw new Error(
      attachmentId
        ? "This attachment has already been pinned."
        : "This message has already been pinned.",
    );
  }

  const pinnedCondition = {
    messageId,
    attachmentId: attachmentId ?? null,
  };

  const updatedConversation = await CONVERSATION_REPOSITORY.updateOne(
    {
      _id: new ObjectId(conversationId),
      status: "active",
      "pinnedMessages.2": { $exists: false }, // đảm bảo lúc add vào db thì chưa được 3phan tử
      pinnedMessages: { $not: { $elemMatch: pinnedCondition } },
    },
    {
      $push: {
        pinnedMessages: {
          messageId,
          attachmentId: attachmentId ?? null,
          pinnedBy: currentUserId,
          pinnedAt: new Date(),
        },
      },
      $set: {
        updatedAt: new Date(),
      },
    },
  );

  if (!updatedConversation) {
    throw new Error(
      "Cannot pin message. Limit reached or message already pinned.",
    );
  }

  const dataCreated = {
    id: message._id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    type: message.type,
    content: message.content ?? null,
    gifUrl: message.gifUrl ?? null,
    attachmentId,
    attachments:
      attachmentId !== null
        ? message.attachments.filter(
          (item) => item.attachmentId === attachmentId,
        )
        : (message.attachments ?? []),
    createdAt: message.createdAt,
  };

  emitPinMessages(currentUserId, dataCreated);
  if (otherUser) {
    emitPinMessages(otherUser.userId, dataCreated);
  }

  return dataCreated;
};

const onGetPinMessages = async (conversationId, currentUserId = null) => {
  if (!conversationId) throw new Error("Unable to load pinned message");

  await verifyActiveParticipant(conversationId, currentUserId);

  const [conversation, pinMessages] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({ _id: new ObjectId(conversationId) }),
    CONVERSATION_REPOSITORY.findManyPinMessages(conversationId, currentUserId)
  ]);

  if (!conversation) throw new Error("Not found conversation");

  return {
    conversationId,
    pinMessages,
  };
};

export const onDeletePinMessages = async ({
  conversationId,
  messageId,
  attachmentId,
  currentUserId,
}) => {
  if (!conversationId) throw new Error("Not found conversation");
  if (!messageId) throw new Error("Not found message");

  await verifyActiveParticipant(conversationId, currentUserId);

  const normalizedAttachmentId =
    attachmentId === "null" || attachmentId === undefined ? null : attachmentId;

  const [conversation, otherUser] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
      conversationId,
      userId: { $ne: currentUserId },
      leftAt: null,
    }),
  ]);

  if (!conversation) throw new Error("Not found conversation");

  if (otherUser) {
    const block = await BLOCK_REPOSITORY.findByBlock(
      currentUserId,
      otherUser.userId.toString(),
    );
    if (block?.status === "blocked") {
      throw new Error(
        "You are not allowed to perform this action. Please unblock the other person.",
      );
    }
  }

  const isPinned = (conversation.pinnedMessages || []).some(
    (item) =>
      item.messageId.toString() === messageId.toString() &&
      (item.attachmentId ?? null) === normalizedAttachmentId,
  );

  if (!isPinned) {
    throw new Error("This message is not pinned.");
  }

  await CONVERSATION_REPOSITORY.deletePinMessage(
    conversationId,
    messageId,
    normalizedAttachmentId,
  );

  const dataDeleted = {
    conversationId,
    messageId,
    attachmentId: normalizedAttachmentId,
  };

  const emitTasks = [emitDeletePinMessages(currentUserId, dataDeleted)];
  if (otherUser) {
    emitTasks.push(emitDeletePinMessages(otherUser.userId, dataDeleted));
  }
  await Promise.all(emitTasks);

  return dataDeleted;
};

const onGetMoreMessages = async ({ conversationId, beforeTimestamp, currentUserId }) => {
  if (!conversationId) throw new Error("Unable to load messages");

  await verifyActiveParticipant(conversationId, currentUserId);

  const messages =
    await MESSAGE_REPOSITORY.onGetMoreMessages(
      conversationId,
      beforeTimestamp,
      currentUserId,
    )

  return { conversationId, messages: messages.reverse() };
};

const onDeleteConversation = async ({ conversationId, currentUserId }) => {
  if (!conversationId) throw new Error("Not found conversation");

  await verifyActiveParticipant(conversationId, currentUserId);

  const conversation = await CONVERSATION_REPOSITORY.findOne({
    _id: new ObjectId(conversationId),
    status: "active",
  });

  if (!conversation) throw new Error("Not found conversation");

  await CONVERSATION_REPOSITORY.updateOne(
    { _id: new ObjectId(conversationId) },
    {
      $addToSet: {
        deletedBy: String(currentUserId),
      },
      $set: {
        updatedAt: new Date(),
      },
    }
  );

  await CONVERSATION_PARTICIPANT_REPOSITORY.updateOne(
    { conversationId, userId: currentUserId },
    {
      $set: {
        deletedAt: new Date()
      },
    },
  );

  const participants = await CONVERSATION_PARTICIPANT_REPOSITORY.find({
    conversationId: String(conversationId),
    leftAt: null,
  });

  const updatedDeletedBy = new Set([...(conversation.deletedBy || []), String(currentUserId)])

  const participantUserIds = participants.map((p) => String(p.userId));

  const isAllDeleted =
    participantUserIds.length > 0 &&
    participantUserIds.every((userId) => updatedDeletedBy.has(userId));

  if (isAllDeleted) {
    await CONVERSATION_REPOSITORY.updateOne(
      { _id: new ObjectId(conversationId) },
      {
        $set: {
          status: CONVERSATION_MODEL.conversationStatus.DELETED,
        },
      }
    );
  }

  return conversation;
};

export const onUpdateTargetLanguage = async ({
  conversationId,
  targetLanguage,
  currentUserId,
}) => {
  if (!conversationId) throw new Error("Not found conversation");
  if (!targetLanguage) throw new Error("Not found target language");

  const [conversation, participants] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.find({
      conversationId,
      leftAt: null,
    }),
  ]);

  if (!conversation) throw new Error("Not found conversation");

  const currentParticipant = participants.find(
    (p) => p.userId.toString() === currentUserId.toString(),
  );
  if (!currentParticipant) {
    throw new Error("You are not an active participant in this conversation");
  }

  const otherUser = participants.find(
    (p) => p.userId.toString() !== currentUserId.toString(),
  );

  if (otherUser) {
    const block = await BLOCK_REPOSITORY.findByBlock(
      currentUserId,
      otherUser.userId.toString(),
    );
    if (block?.status === "blocked") {
      throw new Error(
        "You are not allowed to perform this action. Please unblock the other person.",
      );
    }
  }

  if (currentParticipant.targetLanguage === targetLanguage) {
    return targetLanguage;
  }

  await CONVERSATION_PARTICIPANT_REPOSITORY.updateOne(
    {
      _id: new ObjectId(currentParticipant._id),
      leftAt: null,
    },
    {
      $set: {
        targetLanguage,
        updatedAt: new Date(),
      },
    },
  );

  return targetLanguage;
};

export const CONVERSATION_SERVICE = {
  onGetOrCreateConversation,
  onGetConversationById,
  onGetConversation,
  onPinMessages,
  onGetPinMessages,
  onDeletePinMessages,
  onGetMoreMessages,
  onDeleteConversation,
  onUpdateTargetLanguage
};
