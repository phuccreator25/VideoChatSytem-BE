import { client } from "../../../config/database.js";
import { CONVERSATION_REPOSITORY } from "../../../repository/conversation.repository.js";
import { ObjectId } from "mongodb";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../../repository/conversationParticipant.repository.js";
import { MESSAGE_REPOSITORY } from "../../../repository/message.repository.js";
import { USER_REPOSITORY } from "../../../repository/user.repository.js";
import {
  emitDeleteMessage,
  emitDeletePinMessages,
  emitRevokeMessage,
} from "../../../sockets/emitters/messages.emitter.js";
import { CONTACTS_REPOSITORY } from "../../../repository/contacts.repository.js";
import { BLOCK_REPOSITORY } from "../../../repository/block.repository.js";

export const onDeleteMessage = async ({
  conversationId,
  messageId,
  currentUserId,
}) => {
  if (!conversationId) throw new Error("Not found conversation");
  if (!messageId) throw new Error("Not found message");

  const [conversation, otherUserId, message] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.findOtherUserIdByConversation(
      conversationId,
      currentUserId,
    ),
    MESSAGE_REPOSITORY.findOne({
      _id: new ObjectId(messageId),
      conversationId,
    }),
  ]);

  if (!conversation) throw new Error("Not found conversation");
  if (!message) throw new Error("Not found message");

  if (!otherUserId) {
    throw new Error(
      "You are not allowed to perform this action. Please unblock the other person.",
    );
  }

  const isAlreadyDeleted = (message.deletedBy || []).includes(currentUserId.toString());

  if (!isAlreadyDeleted) {
    await MESSAGE_REPOSITORY.updateOne(
      { _id: new ObjectId(messageId) },
      {
        $addToSet: {
          deletedBy: currentUserId,
        },
      },
    );
  }

  const messageDeleted = {
    id: message._id.toString(),
    conversationId: message.conversationId,
  };

  emitDeleteMessage(currentUserId, messageDeleted);

  return messageDeleted;
};

export const onRevokeMessage = async ({
  conversationId,
  messageId,
  currentUserId,
}) => {
  if (!conversationId) throw new Error("Not found conversation");
  if (!messageId) throw new Error("Not found message");

  const [conversation, message, otherUserId] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    MESSAGE_REPOSITORY.findOne({
      _id: new ObjectId(messageId),
      conversationId,
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.findOtherUserIdByConversation(
      conversationId,
      currentUserId,
    ),
  ]);

  if (!conversation) throw new Error("Not found conversation");
  if (!message) throw new Error("Not found message");

  if (message.senderId.toString() !== currentUserId.toString()) {
    throw new Error("You are not the sender of this message");
  }

  if (message.isRevoked) {
    throw new Error("Message has already been revoked");
  }

  if (!otherUserId) {
    throw new Error(
      "You are not allowed to perform this action. Please unblock the other person.",
    );
  }

  const block = await BLOCK_REPOSITORY.findByBlock(
    currentUserId,
    otherUserId.toString(),
  );
  if (block?.status === "blocked") {
    throw new Error(
      "You are not allowed to perform this action. Please unblock the other person.",
    );
  }

  const session = await client.startSession();
  try {
    session.startTransaction();

    const updateResult = await MESSAGE_REPOSITORY.updateOne(
      {
        _id: new ObjectId(messageId),
        isRevoked: false,
      },
      {
        $set: {
          isRevoked: true,
          revokedAt: new Date(),
        },
      },
      session,
    );

    await CONVERSATION_REPOSITORY.updateOne(
      {
        _id: new ObjectId(conversationId),
        "pinnedMessages.messageId": messageId,
      },
      {
        $pull: {
          pinnedMessages: {
            messageId: messageId,
          },
        },
        $set: {
          updatedAt: new Date(),
        },
      },
      session,
    );

    if (updateResult?.matchedCount === 0) {
      throw new Error("Message has already been revoked");
    }

    await session.commitTransaction();

    const messageRevoked = {
      id: message._id.toString(),
      conversationId: message.conversationId,
    };

    emitRevokeMessage(currentUserId, messageRevoked);
    emitRevokeMessage(otherUserId, messageRevoked);

    const normalizedAttachmentId = message.attachments.length > 0 ? message.attachments[0].id : null

    const dataDeleted = {
      conversationId,
      messageId,
      attachmentId: normalizedAttachmentId,
    };

    const emitTasks = [emitDeletePinMessages(currentUserId, dataDeleted)];
    if (otherUserId) {
      emitTasks.push(emitDeletePinMessages(otherUserId, dataDeleted));
    }

    return messageRevoked;

  } catch (error) {
    if (session) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }


};

export const onSearchMessage = async ({ conversationId, keyword, currentUserId }) => {
  try {
    if (!conversationId) return;

    if (!keyword) throw new Error("Please enter a keyword to search");

    const messages = await MESSAGE_REPOSITORY.searchMessages({
      conversationId,
      keyword,
      currentUserId,
    });

    return messages;
  } catch (error) {
    throw error;
  }
};

export const onSearchMessageGlobal = async (currentUserId, keyword) => {
  try {
    if (!keyword || !keyword.trim()) return [];

    const messages = await MESSAGE_REPOSITORY.searchMessagesGlobal(currentUserId, keyword.trim());

    const formattedMessages = await Promise.all(
      messages.map(async (msg) => {
        let senderName = "User";

        if (currentUserId && msg.senderId) {
          const contactDetail = await CONTACTS_REPOSITORY.findContactDetails(currentUserId, msg.senderId);

          if (contactDetail) {
            senderName = (contactDetail.nickname && contactDetail.nickname.trim())
              ? contactDetail.nickname
              : contactDetail.fullname;
          } else {
            const sender = await USER_REPOSITORY.findById(msg.senderId);
            if (sender) senderName = sender.fullname
          }
        }

        return {
          messageId: msg.id || msg._id.toString(),
          conversationId: msg.conversationId,
          content: msg.content,
          createdAt: msg.createdAt,
          senderName: senderName,
        };
      })
    );

    return formattedMessages;
  } catch (error) {
    throw error;
  }
};
