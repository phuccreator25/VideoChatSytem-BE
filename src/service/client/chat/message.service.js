import { client } from "../../../config/database.js";
import { CONVERSATION_REPOSITORY } from "../../../repository/conversation.repository.js";
import { ObjectId } from "mongodb";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../../repository/conversationParticipant.repository.js";
import { MESSAGE_DELIVERY_REPOSITORY } from "../../../repository/messageDeliveries.repository.js";
import { isUserOnline } from "../../../sockets/socketStore.js";
import { MESSAGE_REPOSITORY } from "../../../repository/message.repository.js";
import { emitNewMessages } from "../../../sockets/emitters/messages.emitter.js";
import { linkPreviewQueue, sendMessageQueue, sendMessageQueueEvents } from "../../../queues/uploadFileQueue.js";
import { BLOCK_REPOSITORY } from "../../../repository/block.repository.js";
import { CONVERSATION_MODEL } from "../../../models/conversation.model.js";
import { UPLOAD_SERVICE } from "../upload.service.js";
import { validateFileCount } from "../../../validations/upload.validation.js";
import { onTranslate } from "../../../helper/translate.js";
import { URL_REGEX } from "../../../data/message.data.js";

const onSendMessageJob = async ({ message, files, conversationId, currentUserId, isResend = false }) => {
  try {
    const otherUserId = await CONVERSATION_PARTICIPANT_REPOSITORY.findOtherUserIdByConversation(conversationId, currentUserId);

    const blockStatus = await BLOCK_REPOSITORY.findBlockStatusBetweenUsers(currentUserId, otherUserId);

    if (blockStatus.isBlockedByMe || blockStatus.isBlockedMe) {
      throw new Error("Cannot send message. Block status active between users.");
    }

    const jobPayload = {
      message: isResend ? { ...message, isResend: true } : message,
      files,
      conversationId,
      currentUserId,
    };

    const job = await sendMessageQueue.add("send-message", jobPayload);

    return await job.waitUntilFinished(sendMessageQueueEvents);

  } catch (error) {
    console.error(`Error adding ${isResend ? "resend" : "send"} message job to queue:`, error);
    throw error;
  }
}

const validateDataMessage = async ({ conversationId, currentUserId }) => {
  if (!conversationId) {
    throw new Error("Not found conversation.");
  }

  if (!currentUserId) {
    throw new Error("Your account does not exist");
  }

  const [conversation, participants] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({ _id: new ObjectId(conversationId) }),
    CONVERSATION_PARTICIPANT_REPOSITORY.find({ conversationId, leftAt: null })
  ])

  const currentParticipant = participants.find(p => p.userId === currentUserId);
  const receiverParticipant = participants.find(p => p.userId !== currentUserId);

  if (!currentParticipant) {
    throw new Error("You are not a participant of this conversation");
  }

  if (!receiverParticipant) {
    throw new Error("Receiver not found.");
  }

  return { conversation, currentParticipant, receiverParticipant };
};

const buildAttachmentsPayload = (files, message, now) => {
  const tempAttachmentIds = (message?.tempAttachmentIds || [])
    .flat()
    .filter(Boolean);

  return (files || []).map((file, index) => {
    const mimeType = file.mimetype || file.mimeType || "";
    const fileName = file.originalname
      ? Buffer.from(file.originalname, "latin1").toString("utf8")
      : file.fileName;

    return {
      attachmentId: new ObjectId().toString(),
      tempAttachmentId: tempAttachmentIds[index] || file.tempAttachmentId || null,
      fileUrl: null,
      fileName,
      fileSize: file.size || file.fileSize || 0,
      mimeType,
      resourceType: file.resourceType || (mimeType.startsWith("image/")
        ? "image"
        : mimeType.startsWith("audio/")
          ? "audio"
          : mimeType.startsWith("video/")
            ? "video"
            : "raw"),
      status: "pending",
      recordDuration: mimeType.startsWith("audio/")
        ? Number(message?.recordDuration || file.recordDuration || 0)
        : null,
      createdAt: now,
      updatedAt: now,
    };
  });
};

const processResendMessageFlow = async ({
  existingMessage,
  message,
  hasFiles,
  attachments,
  currentUserId,
  session,
}) => {
  const pendingOrFailedTempIds = new Set();

  if (existingMessage.attachments?.length > 0) {
    existingMessage.attachments.forEach((att) => {
      if (att.status !== "done") {
        pendingOrFailedTempIds.add(att.tempAttachmentId);
      }
    });

    const updatedAttachments = existingMessage.attachments.map((att) =>
      att.status === "failed" ? { ...att, status: "pending" } : att
    );

    await MESSAGE_REPOSITORY.updateOne(
      { _id: existingMessage._id },
      { $set: { attachments: updatedAttachments } },
      session
    );
  }

  const createdMessage = await MESSAGE_REPOSITORY.findMessageAfterSend(
    existingMessage._id,
    session,
    currentUserId
  );
  createdMessage.tempMessageId = message.tempMessageId;

  const filesPresign =
    hasFiles
      ? attachments.filter((att) => pendingOrFailedTempIds.has(att.tempAttachmentId))
      : [];

  return { createdMessage, filesPresign };
};

const processNewMessage = async ({
  message,
  hasFiles,
  attachments,
  conversationId,
  currentUserId,
  receiverParticipant,
  now,
  session,
}) => {
  const content = message?.content?.trim() || "";
  const hasGif = message?.gifUrl;
  const messageType = hasFiles ? "file" : hasGif ? "gif" : "text";
  const isOnlineReceiver = isUserOnline(receiverParticipant.userId);

  const preview = message.preview
    ? {
      title: message.preview.title,
      description: message.preview.description,
      image: message.preview.image,
      url: message.preview.url,
      siteName: message.preview.siteName,
      domain: message.preview.domain,
    }
    : null;

  const messageCreate = {
    conversationId,
    senderId: currentUserId,
    type: messageType,
    content,
    gifUrl: messageType === "gif" ? message.gifUrl : null,
    attachments,
    preview,
    replyToMessageId: message.replyToMessageId ?? null,
    isEdited: false,
    editedAt: null,
    isRevoked: false,
    revokedAt: null,
    deletedBy: [],
    sendStatus: "sent",
    createdAt: now,
    updatedAt: now,
  };

  const messageCreated = await MESSAGE_REPOSITORY.createOne(messageCreate, session);
  const messageId = messageCreated._id.toString();

  const updateConversationData = {
    lastMessageId: messageId,
    lastMessageAt: now,
    updatedAt: now,
    status: CONVERSATION_MODEL.conversationStatus.ACTIVE,
    deletedBy: [],
  };

  const messageDelivery = {
    messageId,
    userId: receiverParticipant.userId,
    deliveredAt: hasFiles ? null : isOnlineReceiver ? now : null,
    conversationId,
    readAt: null,
    createdAt: now,
    updatedAt: now,
  };

  if (message.type !== "file") {
    await MESSAGE_DELIVERY_REPOSITORY.createOne(messageDelivery, session);
  }
  await CONVERSATION_REPOSITORY.updateOne(
    { _id: new ObjectId(conversationId) },
    { $set: updateConversationData },
    session
  );

  const createdMessage = await MESSAGE_REPOSITORY.findMessageAfterSend(
    messageCreated._id,
    session,
    currentUserId
  );
  createdMessage.tempMessageId = message.tempMessageId;

  const afterCommit = async () => {
    if (!hasFiles) {
      emitNewMessages(receiverParticipant.userId, createdMessage);
      emitNewMessages(currentUserId, createdMessage);
    }

    const match = content.match(URL_REGEX);
    if (match && match.length === 1 && messageType === "text" && !hasFiles && !hasGif) {
      await linkPreviewQueue.add(
        "link-preview-queue",
        {
          messageId,
          url: match[0],
          currentUserId,
          ortherUserId: receiverParticipant.userId,
        },
        {
          attempts: 3,
          backoff: { delay: 1000, type: "exponential" },
        }
      ).catch((error) => console.error("Error adding link-preview-queue job to queue:", error));
    }
  };

  return {
    createdMessage,
    filesPresign: hasFiles ? attachments : [],
    afterCommit,
  };
};

export const onSendMessage = (payload) => onSendMessageJob(payload);

export const onResendMessage = (payload) => onSendMessageJob({ ...payload, isResend: true });

export const processSendMessage = async ({
  message,
  files,
  conversationId,
  currentUserId,
}) => {
  const content = message?.content?.trim() || "";
  const hasGif = message?.gifUrl;
  const fileList = files || [];
  const hasFiles = fileList.length > 0;

  validateFileCount(fileList, "message");

  if (!content && !hasFiles && !hasGif) {
    throw new Error("Please enter the message content");
  }

  const { receiverParticipant } = await validateDataMessage({
    conversationId,
    currentUserId,
  });

  const session = client.startSession();

  const isValidObjectId = (id) =>
    id && typeof id === "string" && ObjectId.isValid(id) && new ObjectId(id).toString() === id;

  try {
    let result;

    await session.withTransaction(async () => {
      const now = new Date();
      const attachments = buildAttachmentsPayload(fileList, message, now);

      let existingMessage = null;
      if (isValidObjectId(message?.messageId)) {
        existingMessage = await MESSAGE_REPOSITORY.findOne(
          { _id: new ObjectId(message.messageId) },
          session
        );
      }

      if (message?.isResend && !existingMessage) {
        throw new Error("Message not found to resend.");
      }

      if (existingMessage) {
        result = await processResendMessageFlow({
          existingMessage,
          message,
          hasFiles,
          attachments,
          currentUserId,
          session,
        });
      } else {
        result = await processNewMessage({
          message,
          hasFiles,
          attachments,
          conversationId,
          currentUserId,
          receiverParticipant,
          now,
          session,
        });
      }
    }, {
      timeoutMS: 15000, // Tối đa 15 giây cho cả transaction lẫn retry
    });

    if (!result) throw new Error("Transaction (send message) completed without result");

    result.afterCommit?.();

    let presignedUrls = [];
    if (result.filesPresign?.length > 0) {
      presignedUrls = await UPLOAD_SERVICE.onPresignURL({
        files: result.filesPresign,
        type: "message",
      });
    }

    return { ...result.createdMessage, presignedUrls };
  } catch (error) {
    console.log("Error occurred while processing message:", message);
    throw error;
  } finally {
    await session.endSession();
  }
};

export const markConversationAsRead = async ({ conversationId, currentUserId }) => {
  try {
    if (!conversationId || !currentUserId) {
      return {
        conversationId,
        readerUserId: currentUserId,
        readAt: null,
        updatedCount: 0,
        messageIds: [],
        senderIds: [],
      };
    }

    const deliveries = await MESSAGE_DELIVERY_REPOSITORY.findMessageAndUpdateRead({
      conversationId,
      currentUserId,
    });

    const readAt = deliveries[0]?.readAt || null;

    return {
      conversationId,
      readerUserId: currentUserId,
      readAt,
      updatedCount: deliveries.length,
      messageIds: deliveries.map((item) => item.messageId),
      senderId: deliveries[0]?.senderId,
    };
  } catch (error) {
    throw error;
  }
};

export const onTranslationMessage = async ({ messageId, currentUserId }) => {
  try {
    if (!messageId) throw new Error("Message not found");
    if (!currentUserId) throw new Error("User not found");

    const message = await MESSAGE_REPOSITORY.findOne({ _id: new ObjectId(messageId), isRevoked: false, type: 'text' });
    if (!message) throw new Error("Message not found");
    if (!message.content || !message.content.trim()) {
      throw new Error("Message content is empty");
    }

    const conversationParticipant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne(
      {
        conversationId: message.conversationId,
        userId: currentUserId,
      }
    );

    if (!conversationParticipant) throw new Error("Target language not found");

    const targetLangClean = (conversationParticipant.targetLanguage || "en").trim().toLowerCase();

    if (message.translations?.[targetLangClean]) {
      return {
        translation: message.translations[targetLangClean],
        targetLanguage: targetLangClean,
        messageId,
      };
    }

    const translation = await onTranslate(message.content, targetLangClean);

    if (!translation || !translation.translation) throw new Error('Translation Failed');

    if (translation.detectedSourceLanguage === targetLangClean) {
      return {
        translation: message.content,
        targetLanguage: targetLangClean,
        messageId,
      };
    }

    await MESSAGE_REPOSITORY.updateOne(
      { _id: new ObjectId(messageId) },
      {
        $set: {
          [`translations.${targetLangClean}`]: translation.translation,
          updatedAt: new Date(),
        },
      }
    );

    return {
      translation: translation.translation,
      targetLanguage: targetLangClean,
      messageId,
    };
  } catch (error) {
    console.error('Translation Failed', error);
    throw error;
  }
};
