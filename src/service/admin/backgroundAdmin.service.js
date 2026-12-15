import { ObjectId } from "mongodb";
import { CHAT_BACKGROUND_REPOSITORY } from "../../repository/chatBackground.repository.js";
import { CONVERSATION_REPOSITORY } from "../../repository/conversation.repository.js";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../../repository/conversationParticipant.repository.js";
import { UPLOAD_S3 } from "../../helper/uploadS3.js";
import { backgroundTypes } from "../../data/background.data.js";
import { emitConversationBackgroundUpdated } from "../../sockets/emitters/messages.emitter.js";

const onGetData = async ({ filters = {}, page = 1, limit = 8 } = {}) => {
  const query = {};

  if (filters.type) {
    query.type = filters.type;
  }

  if (typeof filters.isActive === "boolean") {
    query.isActive = filters.isActive;
  }

  if (filters.search?.trim()) {
    query.name = { $regex: filters.search.trim(), $options: "i" };
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 8));
  const skip = (pageNum - 1) * parsedLimit;

  const [backgrounds, total] = await Promise.all([
    CHAT_BACKGROUND_REPOSITORY.findMany(query, {
      sort: { createdAt: -1 },
      skip,
      limit: parsedLimit,
    }),
    CHAT_BACKGROUND_REPOSITORY.countDocuments(query),
  ]);

  return {
    backgrounds,
    pagination: {
      total,
      totalPages: Math.ceil(total / parsedLimit),
      page: pageNum,
      limit: parsedLimit,
    },
  };
};

const onCreate = async (payload, adminId) => {
  const result = await CHAT_BACKGROUND_REPOSITORY.createOne({
    name: payload.name,
    type: payload.type,
    value: payload.value,
    isActive: payload.isActive,
    createdBy: adminId || null,
  });

  return result;
};

const onUpdate = async (id, payload) => {
  if (!id) throw new Error("Id is required");

  const existing = await CHAT_BACKGROUND_REPOSITORY.findOne({
    _id: new ObjectId(id)
  });

  if (!existing) throw new Error("Background not found");

  return await CHAT_BACKGROUND_REPOSITORY.updateOne({ _id: new ObjectId(id) }, payload);
};

const onGetUsage = async (id) => {
  if (!id || !ObjectId.isValid(id)) throw new Error("Invalid background id");

  const existing = await CHAT_BACKGROUND_REPOSITORY.findOne({
    _id: new ObjectId(id),
  });

  if (!existing) throw new Error("Background not found");

  const usageCount = await CONVERSATION_REPOSITORY.countDocuments({
    "background.backgroundId": String(id),
    status: "active",
  });

  return { usageCount };
};

const onDelete = async (id) => {
  if (!id) throw new Error("Id is required");

  const existing = await CHAT_BACKGROUND_REPOSITORY.findOne({
    _id: new ObjectId(id)
  });

  if (!existing) throw new Error("Background not found");

  await CHAT_BACKGROUND_REPOSITORY.deleteOne({ _id: new ObjectId(id) });

  const conversation = await CONVERSATION_REPOSITORY.findMany(
    { "background.backgroundId": String(id) },
    { projection: { _id: 1 } }
  );

  if (conversation.length > 0) {
    await CONVERSATION_REPOSITORY.updateMany(
      { "background.backgroundId": String(id) },
      { background: null }
    );

    await Promise.all(
      conversation.map(async (conv) => {

        const conversationId = String(conv._id);
        const participants = await CONVERSATION_PARTICIPANT_REPOSITORY.find({
          conversationId,
          leftAt: null,
        });

        participants.forEach((p) => {
          emitConversationBackgroundUpdated(String(p.userId), {
            conversationId,
            background: null,
          });
        });
      })
    );
  }

  if (existing.type === backgroundTypes.IMAGE && existing.value) {
    await UPLOAD_S3.onDeleteByUrls([existing.value], [
      "media/backgrounds/admin/",
      "backgrounds/admin/",
    ]);
  }

  return true;
};

export const BACKGROUND_ADMIN_SERVICE = {
  onGetData,
  onCreate,
  onUpdate,
  onGetUsage,
  onDelete,
};
