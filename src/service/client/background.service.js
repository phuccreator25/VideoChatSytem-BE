import { ObjectId } from "mongodb";
import { CHAT_BACKGROUND_REPOSITORY } from "../../repository/chatBackground.repository.js";
import { CONVERSATION_REPOSITORY } from "../../repository/conversation.repository.js";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../repository/conversationParticipant.repository.js";
import { UPLOAD_S3 } from "../../helper/uploadS3.js";
import { backgroundTypes, MAX_UPLOADED_BACKGROUNDS } from "../../data/background.data.js";
import { emitConversationBackgroundUpdated } from "../../sockets/emitters/messages.emitter.js";

const verifyConversationAccess = async (conversationId, currentUserId) => {
  if (!conversationId) throw new Error("Invalid conversation id");

  const [conversation, participants] = await Promise.all([
    CONVERSATION_REPOSITORY.findOne({
      _id: new ObjectId(conversationId),
      status: "active",
    }),
    CONVERSATION_PARTICIPANT_REPOSITORY.find({
      conversationId: String(conversationId),
      leftAt: null,
    }),
  ]);

  if (!conversation) throw new Error("Conversation not found");

  const isParticipant = participants.some(
    (p) => String(p.userId) === String(currentUserId)
  );

  if (!isParticipant) throw new Error("You are not a participant of this conversation");

  return { conversation, participants };
};

const emitBackgroundToParticipants = (participants, payload) => {
  participants.forEach((participant) => {
    emitConversationBackgroundUpdated(String(participant.userId), payload);
  });
};

const onGetPresets = async (filters = {}) => {
  const query = { isActive: true };
  if (filters.type) {
    query.type = filters.type;
  }

  return await CHAT_BACKGROUND_REPOSITORY.findMany(query, {
    sort: { createdAt: -1 },
  });
};

const onUpdateBackground = async ({ conversationId, currentUserId, payload }) => {
  const { conversation, participants } = await verifyConversationAccess(
    conversationId,
    currentUserId
  );

  const { backgroundId, uploadedBackgroundId } = payload || {};
  let nextBackground = null;

  if (backgroundId) {
    if (!backgroundId) throw new Error("Invalid background id");

    const updateData = await CHAT_BACKGROUND_REPOSITORY.findOne({
      _id: new ObjectId(backgroundId),
      isActive: true,
    });

    if (!updateData) throw new Error("Background preset not found or inactive");

    nextBackground = {
      type: updateData.type,
      backgroundId: String(updateData._id),
      value: updateData.value,
      updatedBy: String(currentUserId),
      updatedAt: new Date(),
    };
  } else if (uploadedBackgroundId) {
    const uploadedList = conversation.uploadedBackgrounds || [];
    const matched = uploadedList.find(
      (item) => String(item.id) === String(uploadedBackgroundId)
    );

    if (!matched) {
      const error = new Error("Uploaded background not found in this conversation");
      error.statusCode = 404;
      throw error;
    }

    nextBackground = {
      type: backgroundTypes.IMAGE,
      backgroundId: null,
      value: matched.url,
      updatedBy: String(currentUserId),
      updatedAt: new Date(),
    };
  }

  await CONVERSATION_REPOSITORY.updateOne(
    { _id: new ObjectId(conversationId) },
    {
      $set: {
        background: nextBackground,
        updatedAt: new Date(),
      },
    }
  );

  emitBackgroundToParticipants(participants, {
    conversationId: String(conversationId),
    background: nextBackground,
  });

  return {
    background: nextBackground,
  };
};

const onUploadBackground = async ({ conversationId, currentUserId, url }) => {
  if (!url || typeof url !== "string" || !url.trim()) throw new Error("Background image url is required");

  const { conversation, participants } = await verifyConversationAccess(
    conversationId,
    currentUserId
  );

  if ((conversation.uploadedBackgrounds || []).length >= MAX_UPLOADED_BACKGROUNDS) {
    throw new Error(
      `Maximum ${MAX_UPLOADED_BACKGROUNDS} uploaded backgrounds allowed per conversation. Please delete one first.`
    );
  }

  const cleanUrl = url.trim();
  const uploadedItem = {
    id: new ObjectId().toString(),
    url: cleanUrl,
    uploadedBy: String(currentUserId),
    uploadedAt: new Date(),
  };

  const nextBackground = {
    type: backgroundTypes.IMAGE,
    backgroundId: null,
    value: cleanUrl,
    updatedBy: String(currentUserId),
    updatedAt: new Date(),
  };

  await CONVERSATION_REPOSITORY.updateOne(
    { _id: new ObjectId(conversationId) },
    {
      $push: {
        uploadedBackgrounds: {
          $each: [uploadedItem],
          $position: 0,
        },
      },
      $set: {
        background: nextBackground,
        updatedAt: new Date(),
      },
    }
  );

  const nextUploadedBackgrounds = [
    uploadedItem,
    ...(conversation.uploadedBackgrounds || []),
  ];

  emitBackgroundToParticipants(participants, {
    conversationId: String(conversationId),
    background: nextBackground,
    uploadedBackgrounds: nextUploadedBackgrounds,
  });

  return {
    background: nextBackground,
    uploadedBackgrounds: nextUploadedBackgrounds,
  };
};

const onDeleteUploadedBackground = async ({
  conversationId,
  currentUserId,
  bgId,
}) => {
  if (!bgId) throw new Error("Uploaded background id is required");

  const { conversation, participants } = await verifyConversationAccess(
    conversationId,
    currentUserId
  );

  const existingList = conversation.uploadedBackgrounds || [];
  const isBackgroundExist = existingList.find((item) => String(item.id) === String(bgId));

  if (!isBackgroundExist) throw new Error("Uploaded background not found");

  const isCurrentlyActive =
    !conversation.background?.backgroundId &&
    conversation.background?.value === isBackgroundExist.url;

  const nextBackground = isCurrentlyActive ? null : conversation.background || null;
  //Lọc sẵn mảng bg mới trả về fe tránh call DB tiếp
  const nextUploadedBackgrounds = existingList.filter(
    (item) => String(item.id) !== String(bgId)
  );

  await CONVERSATION_REPOSITORY.updateOne(
    { _id: new ObjectId(conversationId) },
    {
      $pull: {
        uploadedBackgrounds: { id: String(bgId) },
      },
      $set: {
        background: nextBackground,
        updatedAt: new Date(),
      },
    }
  );

  await UPLOAD_S3.onDeleteByUrls(
    [isBackgroundExist.url],
    [
      `media/backgrounds/conversation/${conversationId}/`,
      `backgrounds/conversation/${conversationId}/`,
    ]
  );

  emitBackgroundToParticipants(participants, {
    conversationId: String(conversationId),
    background: nextBackground,
    uploadedBackgrounds: nextUploadedBackgrounds,
  });

  return {
    background: nextBackground,
    uploadedBackgrounds: nextUploadedBackgrounds,
  };
};

export const BACKGROUND_SERVICE = {
  onGetPresets,
  onUpdateBackground,
  onUploadBackground,
  onDeleteUploadedBackground,
};
