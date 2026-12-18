import { ObjectId } from "mongodb";
import { UPLOAD_S3 } from "../../helper/uploadS3.js";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../repository/conversationParticipant.repository.js";
import { MESSAGE_REPOSITORY } from "../../repository/message.repository.js";
import { MESSAGE_DELIVERY_REPOSITORY } from "../../repository/messageDeliveries.repository.js";
import { emitNewMessages } from "../../sockets/emitters/messages.emitter.js";
import { validateUploadFile, validateFileCount } from "../../validations/upload.validation.js";
import { isUserOnline } from "../../sockets/socketStore.js";
import { CHUNK_SIZE } from "../../data/upload.data.js";
import { CONVERSATION_REPOSITORY } from "../../repository/conversation.repository.js";
import { verifyActiveParticipant } from "../../helper/conversationAuth.js";

const FOLDER_BY_TYPE = {
  message: "media/messageFiles",
  avatar: "media/avatars",
  reports: "media/tempReports",
  background: "media/backgrounds",
};

const resolveUploadFolder = (type, conversationId = null) => {
  if (type === "background") {
    return conversationId
      ? `media/backgrounds/conversation/${conversationId}`
      : "media/backgrounds/admin";
  }

  return FOLDER_BY_TYPE[type];
};

const onPresignURL = async ({ files, type = "message", userId = null, conversationId = null, isAdmin = false }) => {
  if (!FOLDER_BY_TYPE[type]) {
    throw new Error("Invalid upload type");
  }

  if (type === "background" && !isAdmin) {
    if (!conversationId) {
      throw new Error("conversationId is required for background upload");
    }
    await verifyActiveParticipant(conversationId, userId);
  }

  const targetFolder = resolveUploadFolder(type, conversationId);

  const fileList = Array.isArray(files)
    ? files
    : (files && typeof files === "object" ? [files] : []);

  validateFileCount(fileList, type);

  if (type === "background" && conversationId && ObjectId.isValid(conversationId)) {
    const conversation = await CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    });
    if (conversation && (conversation.uploadedBackgrounds || []).length >= 3) {
      throw new Error("Maximum 3 uploaded backgrounds allowed per conversation. Please delete one first.");
    }
  }

  let uploadSessionId = null;
  if (type === 'reports') {
    uploadSessionId = new ObjectId().toString();
  }

  const presignUrls = await Promise.all(
    fileList.map(async (file) => {
      validateUploadFile(file, type);

      const tempId = file.tempAttachmentId;
      const size = Number(file.fileSize || 0);

      if (size < CHUNK_SIZE || type === "background") {
        const result = await UPLOAD_S3.onGeneratePresignURL({
          folder: targetFolder,
          userId,
          tempAttachmentId: tempId,
          filename: file.fileName,
          mimeType: file.mimeType,
          uploadSessionId: uploadSessionId
        });

        return {
          uploadType: "single",
          tempAttachmentId: tempId,
          s3Key: result.s3Key || result.fileName,
          publicUrl: result.publicUrl,
          originalFileName: file.fileName,
          mimeType: file.mimeType,
          presignedUrl: result.url,
          uploadSessionId: uploadSessionId,
        };
      }

      const multiResult = await UPLOAD_S3.onGenerateMultiPartUploadURL({
        folder: targetFolder,
        userId,
        tempAttachmentId: tempId,
        filename: file.fileName,
        mimeType: file.mimeType,
      });

      const totalParts = Math.ceil(size / CHUNK_SIZE);

      const parts = await Promise.all(
        Array.from({ length: totalParts }, async (_, index) => {
          const partNumber = index + 1;
          const result = await UPLOAD_S3.onGeneratePartPresignedURL({
            s3Key: multiResult.s3Key,
            uploadId: multiResult.uploadId,
            partNumber,
          });
          return {
            partNumber,
            presignedUrl: result.url || result.presignedUrl,
          };
        })
      );

      return {
        uploadType: "multipart",
        tempAttachmentId: tempId,
        s3Key: multiResult.s3Key,
        uploadId: multiResult.uploadId,
        originalFileName: file.fileName,
        mimeType: file.mimeType,
        parts,
        totalParts,
      };

    })
  );

  return presignUrls;
};

const onUpdateStatus = async ({
  messageId,
  tempMessageId,
  successAttachmentIds = [],
  failedAttachmentIds = [],
  currentUserId = null,
}) => {
  try {
    if (!messageId || !ObjectId.isValid(String(messageId))) {
      throw new Error("Invalid messageId.");
    }

    const currentMsg = await MESSAGE_REPOSITORY.findOne({
      _id: new ObjectId(messageId),
    });

    if (!currentMsg) {
      throw new Error("Message not found.");
    }

    if (currentUserId && String(currentMsg.senderId) !== String(currentUserId)) {
      throw new Error("You are not authorized to update this message.");
    }

    const currentMsgAttachments = currentMsg.attachments || [];

    const attachmentUpdates = [
      ...successAttachmentIds.map((tempAttachmentId) => {
        const att = currentMsgAttachments.find(
          (a) => a.tempAttachmentId === tempAttachmentId
        );
        return {
          tempAttachmentId,
          status: "done",
          fileUrl: UPLOAD_S3.onGetURL(
            "message",
            null,
            att?.tempAttachmentId,
            att?.fileName
          ),
        };
      }),
      ...failedAttachmentIds.map((tempAttachmentId) => ({
        tempAttachmentId,
        status: "failed",
        fileUrl: null,
      })),
    ];

    if (attachmentUpdates.length > 0) {
      await MESSAGE_REPOSITORY.bulkUpdateAttachmentStatuses({
        messageId,
        updates: attachmentUpdates,
      });
    }

    const updatedMessage = await MESSAGE_REPOSITORY.findMessageAfterSend(
      messageId,
      null,
      currentMsg.senderId
    );

    if (!updatedMessage) return null;

    if (tempMessageId) {
      updatedMessage.tempMessageId = tempMessageId;
    }

    const receiverParticipant =
      await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
        conversationId: updatedMessage.conversationId,
        userId: { $ne: updatedMessage.senderId },
        leftAt: null,
      });

    const receiverId = receiverParticipant?.userId;

    const doneAttachments = updatedMessage.attachments.filter(
      (att) => att.status === "done"
    );

    if (receiverId && doneAttachments.length > 0) {
      const now = new Date();
      const existingDelivery = await MESSAGE_DELIVERY_REPOSITORY.findOne({
        messageId,
        userId: receiverId,
      });

      if (!existingDelivery) {
        await MESSAGE_DELIVERY_REPOSITORY.createOne({
          messageId,
          userId: receiverId,
          conversationId: updatedMessage.conversationId,
          deliveredAt: isUserOnline(receiverId) ? now : null,
          readAt: null,
          createdAt: now,
          updatedAt: now,
        });
      } else if (isUserOnline(receiverId) && !existingDelivery.deliveredAt) {
        await MESSAGE_DELIVERY_REPOSITORY.updateOne(
          { messageId, userId: receiverId, deliveredAt: null },
          { $set: { deliveredAt: now, updatedAt: now } }
        );
      }
    }

    emitNewMessages(updatedMessage.senderId, updatedMessage);

    if (receiverId && doneAttachments.length > 0) {
      emitNewMessages(receiverId, {
        ...updatedMessage,
        attachments: doneAttachments,
      });
    }

    return updatedMessage;
  } catch (error) {
    console.error("Error updating attachment status:", error);
    throw error;
  }
};

const onCompleteMultipart = async ({ uploadId, s3Key, parts, currentUserId = null }) => {
  try {
    if (!s3Key || typeof s3Key !== "string" || !s3Key.startsWith("media/")) {
      throw new Error("Invalid S3 key.");
    }
    if (currentUserId && s3Key.includes("/avatars/") && !s3Key.includes(String(currentUserId))) {
      throw new Error("You are not authorized to complete this upload.");
    }
    const result = await UPLOAD_S3.onCompleteMultipart({ uploadId, s3Key, parts });
    return result;
  } catch (error) {
    console.error("Error completing multipart upload:", error);
    throw error;
  }
};

const onCancelBeacon = async ({ failedAttachmentIds = [], currentUserId = null }) => {
  if (failedAttachmentIds.length > 0) {
    await Promise.all(
      failedAttachmentIds.map((tempAttachmentId) =>
        MESSAGE_REPOSITORY.updateAttachmentStatusByTempId({
          tempAttachmentId,
          status: "failed",
          fileUrl: null,
          senderId: currentUserId,
        })
      )
    );
  }
};

export const UPLOAD_SERVICE = {
  onPresignURL,
  onUpdateStatus,
  onCompleteMultipart,
  onCancelBeacon,
};
