import { ObjectId } from "mongodb";
import { GET_DB } from "../config/database.js";
import { MESSAGE_MODEL } from "../models/message.model.js";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "./conversationParticipant.repository.js";

const COLLECTION_NAME = MESSAGE_MODEL.COLLECTION_MESSAGE_NAME;

const buildMessagePipeline = ({
  match,
  sort = null,
  skip = null,
  limit = null,
  currentUserId = null,
}) => {
  const pipeline = [
    {
      $match: match,
    },
  ];

  if (sort) pipeline.push({ $sort: sort });
  if (skip !== null) pipeline.push({ $skip: skip });
  if (limit !== null) pipeline.push({ $limit: limit });

  const currentUserIdStr = currentUserId ? String(currentUserId) : null;

  // Giữ nguyên lookup gốc của bạn
  pipeline.push(
    {
      $lookup: {
        from: "messageDeliveries",
        let: { messageIdStr: { $toString: "$_id" } },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ["$messageId", "$$messageIdStr"] },
            },
          },
        ],
        as: "deliveries",
      },
    },
    {
      $lookup: {
        from: "messages",
        let: { replyId: "$replyToMessageId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $ne: ["$$replyId", null] },
                  { $ne: ["$$replyId", ""] },
                  {
                    $eq: [
                      "$_id",
                      { $convert: { input: "$$replyId", to: "objectId", onError: null, onNull: null } }
                    ]
                  },
                ],
              },
            }
          },
          { $addFields: { id: { $toString: "$_id" } } },
          {
            $project: {
              _id: 0,
              id: 1,
              senderId: 1,
              type: 1,
              content: 1,
              gifUrl: 1,
              attachments: 1,
              createdAt: 1,
              isRevoked: 1,
              revokedAt: 1,
            },
          },
        ],
        as: "replyMessageArr",
      },
    },
    {
      $addFields: {
        replyMessage: { $arrayElemAt: ["$replyMessageArr", 0] }, // Vì tin nhắn chỉ có 1 nên khi lookup -> array thì lấy message đầu tiên trong array
      },
    }
  );

  pipeline.push({
    $lookup: {
      from: "messageReactions",
      let: {
        messageIdStr: { $toString: "$_id" },
        currentUserId: currentUserIdStr
      },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ["$messageId", "$$messageIdStr"] },
          },
        },
        {
          $lookup: {
            from: "users",
            let: { reactionUserId: "$userId" },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$_id", { $toObjectId: "$$reactionUserId" }] },
                },
              },
            ],
            as: "userDoc",
          },
        },
        { $unwind: { path: "$userDoc", preserveNullAndEmptyArrays: true } }, // preserveNullAndEmptyArrays để tránh bị mất kết quả khi không có dữ liệu
        {
          $lookup: {
            from: "contacts",
            let: { reactionUserId: "$userId" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$ownerId", "$$currentUserId"] },
                      { $eq: ["$contactUserId", "$$reactionUserId"] },
                    ],
                  },
                }
              },
              { $limit: 1 },
            ],
            as: "contactDoc",
          },
        },
        { $unwind: { path: "$contactDoc", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 0,
            userId: { $toString: "$userId" }, // Ép kiểu về String để trả về FE cho đồng nhất
            emotion: "$emotion",
            createdAt: 1,
            name: {
              $cond: [ // Tương đương case if-else
                { $eq: [{ $toString: "$userId" }, "$$currentUserId"] },
                "You",
                {
                  $cond: [
                    {
                      $and: [
                        { $ifNull: ["$contactDoc.nickname", false] },
                        { $ne: [{ $trim: { input: "$contactDoc.nickname" } }, ""] }
                      ]
                    },
                    "$contactDoc.nickname",
                    { $ifNull: ["$userDoc.fullname", "Unknown user"] },
                  ],
                },
              ],
            },
          },
        },
      ],
      as: "reactions",
    },
  });

  // Tái sử dụng tính toán status và ánh xạ mảng cũ của bạn
  pipeline.push(
    {
      $addFields: {
        id: { $toString: "$_id" },
        attachmentCount: { $size: { $ifNull: ["$attachments", []] } },
        hasDoneAttachment: {
          $gt: [
            {
              $size: {
                $filter: {
                  input: { $ifNull: ["$attachments", []] },
                  as: "attachment",
                  cond: { $eq: ["$$attachment.status", "done"] },
                },
              },
            },
            0,
          ],
        },
      },
    },
    {
      $addFields: {
        status: {
          $cond: [
            {
              $and: [
                { $gt: ["$attachmentCount", 0] },
                { $eq: ["$hasDoneAttachment", false] },
              ],
            },
            "sending",
            {
              $cond: [
                {
                  $gt: [
                    {
                      $size: {
                        $filter: {
                          input: "$deliveries",
                          as: "delivery",
                          cond: { $ne: ["$$delivery.readAt", null] },
                        },
                      },
                    },
                    0,
                  ],
                },
                "read",
                {
                  $cond: [
                    {
                      $gt: [
                        {
                          $size: {
                            $filter: {
                              input: "$deliveries",
                              as: "delivery",
                              cond: { $ne: ["$$delivery.deliveredAt", null] },
                            },
                          },
                        },
                        0,
                      ],
                    },
                    "delivered",
                    "sent",
                  ],
                },
              ],
            },
          ],
        },
        deliveries: {
          $map: {
            input: "$deliveries",
            as: "delivery",
            in: {
              id: { $toString: "$$delivery._id" },
              messageId: "$$delivery.messageId",
              userId: "$$delivery.userId",
              deliveredAt: "$$delivery.deliveredAt",
              readAt: "$$delivery.readAt",
            },
          },
        },
      },
    },
    {
      $addFields: {
        attachments: {
          $cond: [
            {
              $and: [
                { $ne: [currentUserIdStr, null] },
                { $ne: ["$senderId", currentUserIdStr] },
              ],
            },
            {
              $filter: {
                input: { $ifNull: ["$attachments", []] },
                as: "att",
                cond: { $eq: ["$$att.status", "done"] },
              },
            },
            "$attachments",
          ],
        },
      },
    },
    {
      $match: {
        $or: [
          // 1. Người gửi hoặc query hệ thống -> Giữ lại tất cả tin nhắn
          { senderId: currentUserIdStr },
          { $expr: { $eq: [currentUserIdStr, null] } },

          // 2. Người nhận -> Nếu type là "file", bắt buộc mảng attachments (đã lọc "done") phải có ít nhất 1 file (> 0)
          {
            senderId: { $ne: currentUserIdStr },
            $or: [
              { type: { $ne: "file" } },
              { "attachments.0": { $exists: true } }, // check xem có null không -> trỏ ngay đến phần tử đầu
            ],
          },
        ],
      },
    },
    {
      $project: {
        _id: 0,
        id: 1,
        conversationId: 1,
        senderId: 1,
        type: 1,
        content: 1,
        gifUrl: 1,
        attachments: 1,
        fileUrl: 1,
        fileName: 1,
        fileSize: 1,
        replyToMessageId: 1,
        replyMessage: 1,
        isEdited: 1,
        editedAt: 1,
        isRevoked: 1,
        revokedAt: 1,
        deletedAt: 1,
        createdAt: 1,
        updatedAt: 1,
        deliveries: 1,
        status: 1,
        reactions: 1, // ĐƯA THÊM REACTIONS VÀO ĐẦU RA PROJECT
        preview: 1,
        messageType: 1,
        callInfo: 1,
        moderation: 1
      },
    }
  );

  return pipeline;
};

const createOne = async (data, session = null) => {
  const validatedData = await MESSAGE_MODEL.validateData(data);
  const options = session ? { session } : {};

  const result = await GET_DB()
    .collection(COLLECTION_NAME)
    .insertOne(validatedData, options);

  return {
    _id: result.insertedId,
    ...validatedData,
  };
};

const findByConversationId = async (
  conversationId, currentUserId = null,
  { limit = 30, skip = 0, sort = { createdAt: 1 }, session = null, participantDeletedAt = undefined } = {},
) => {
  const options = session ? { session } : undefined;

  let resolvedDeletedAt = participantDeletedAt;
  if (resolvedDeletedAt === undefined) {
    const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
      conversationId,
      userId: currentUserId
    });
    resolvedDeletedAt = participant?.deletedAt ?? null;
  }

  const match = { conversationId };
  if (resolvedDeletedAt) {
    match.createdAt = { $gt: resolvedDeletedAt };
  }
  if (currentUserId) {
    match.deletedBy = {
      $nin: [currentUserId],
    };
  }

  const pipeline = buildMessagePipeline({
    match,
    sort,
    skip,
    limit,
    currentUserId,
  });

  return await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate(pipeline, options)
    .toArray();
};

const findMessageAfterSend = async (messageId, session = null, currentUserId = null) => {
  const options = session ? { session } : undefined;

  const pipeline = buildMessagePipeline({
    match: {
      _id: new ObjectId(messageId),
    },
    currentUserId,
  });

  const result = await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate(pipeline, options)
    .toArray();

  return result[0] || null;
};

const updateAttachmentStatus = async ({
  messageId,
  attachmentId,
  status,
  session = null,
}) => {
  const options = session ? { session } : {};

  return await GET_DB()
    .collection(COLLECTION_NAME)
    .updateOne(
      {
        _id: new ObjectId(messageId),
        "attachments.attachmentId": attachmentId,
      },
      {
        $set: {
          "attachments.$.status": status,
          "attachments.$.updatedAt": new Date(),
          updatedAt: new Date(),
        },
      },
      options,
    );
};


const findOne = async (filters = {}, session = null) => {
  return await GET_DB().collection(COLLECTION_NAME)
    .findOne(filters, { session })
}

const updateOne = async (filter = {}, updateData = {}, session = null) => {
  return await GET_DB().collection(COLLECTION_NAME)
    .updateOne(filter, updateData, { session })
}

const searchMessages = async ({ conversationId, keyword, currentUserId, session = null }) => {
  const options = session ? { session } : undefined;

  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId,
    userId: currentUserId,
    leftAt: null,
  });

  if (!participant) return [];

  const escapedKeyword = String(keyword || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const match = {
    conversationId,
    content: { $regex: escapedKeyword, $options: "i" },
    isRevoked: false,
  };

  if (participant?.deletedAt) {
    match.createdAt = { $gt: participant.deletedAt };
  }

  if (currentUserId) {
    match.deletedBy = {
      $nin: [currentUserId],
    };
  }

  const pipeline = buildMessagePipeline({
    match,
    sort: { createdAt: 1 },
    currentUserId,
  });

  return await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate(pipeline, options)
    .toArray();
};

const onGetMoreMessages = async (
  conversationId,
  beforeTimestamp,
  currentUserId,
  limit = 30,
  skip = 0
) => {

  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId,
    userId: currentUserId
  });

  const match = {
    conversationId,
    createdAt: { $lt: new Date(beforeTimestamp) },
    isRevoked: false,

  };

  if (participant?.deletedAt) {
    match.createdAt.$gt = participant.deletedAt;
  }

  if (currentUserId) {
    match.deletedBy = { $nin: [currentUserId] };
  }

  const pipeline = buildMessagePipeline({
    match,
    sort: { createdAt: -1 },
    skip,
    limit,
    currentUserId,
  });

  return await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate(pipeline)
    .toArray();
};

const onGetShareMedia = async (conversationId, limit = 20, skip = 0, currentUserId) => {

  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId,
    userId: currentUserId
  });

  const match = {
    conversationId,
    isRevoked: false,
    type: "file"
  }

  if (participant?.deletedAt) {
    match.createdAt = { $gt: participant.deletedAt };
  }

  if (currentUserId) {
    match.deletedBy = { $nin: [currentUserId] };
  }

  const results = await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate([
      { $match: match },
      { $unwind: "$attachments" },
      { $match: { "attachments.resourceType": { $in: ["image", "video"] }, "attachments.status": "done", } },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: limit }
    ])
    .toArray();

  return results.map((item) => ({
    fileUrl: item.attachments.fileUrl,
    fileName: item.attachments.fileName,
    fileSize: item.attachments.fileSize,
    mimeType: item.attachments.mimeType,
    messageId: item._id,
    conversationId: item.conversationId,
    createdAt: item.createdAt,
  }));
};

const onGetShareFiles = async (conversationId, limit = 20, skip = 0, currentUserId) => {
  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId,
    userId: currentUserId
  });

  const match = {
    conversationId,
    isRevoked: false,
    type: "file"
  }

  if (participant?.deletedAt) {
    match.createdAt = { $gt: participant.deletedAt };
  }

  if (currentUserId) {
    match.deletedBy = { $nin: [currentUserId] };
  }

  const results = await GET_DB()
    .collection(COLLECTION_NAME)
    .aggregate([
      { $match: match },
      { $unwind: "$attachments" },
      { $match: { "attachments.resourceType": { $nin: ["image", "video"] }, "attachments.status": "done", } },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: limit }
    ])
    .toArray();

  return results.map((item) => ({
    fileUrl: item.attachments.fileUrl,
    fileName: item.attachments.fileName,
    fileSize: item.attachments.fileSize,
    mimeType: item.attachments.mimeType,
    messageId: item._id,
    conversationId: item.conversationId,
    createdAt: item.createdAt,
  }));
};

const onGetShareLinks = async (conversationId, limit = 20, skip = 0, currentUserId) => {
  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId,
    userId: currentUserId
  });

  const match = {
    conversationId,
    isRevoked: false,
    type: "text",
    content: { $regex: /https?:\/\/[^\s]+/ },
  };

  if (participant?.deletedAt) {
    match.createdAt = { $gt: participant.deletedAt };
  }

  if (currentUserId) {
    match.deletedBy = { $nin: [currentUserId] };
  }

  const results = await GET_DB()
    .collection(COLLECTION_NAME)
    .find(match)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .toArray();

  return results.flatMap((item) => {
    const urls = item.content.match(/https?:\/\/[^\s]+/g) || [];
    return urls.map((url, index) => {
      let title = "Web Link";
      let domain = "";
      try {
        const parsedUrl = new URL(url);
        const hostname = parsedUrl.hostname.replace("www.", "");
        domain = hostname;
        title = hostname.charAt(0).toUpperCase() + hostname.slice(1);
      } catch (e) {
        console.log('error on get link preview', e);
      }
      return {
        id: `${item._id}-${index}`,
        url,
        title,
        domain,
        messageId: item._id,
        conversationId: item.conversationId,
        createdAt: item.createdAt,
      };
    });
  });
};

const searchMessagesGlobal = async (currentUserId, keyword, limit = 10) => {
  try {
    const participants = await CONVERSATION_PARTICIPANT_REPOSITORY.find({
      userId: currentUserId,
    });

    if (!participants || participants.length === 0) return [];

    const conversationConditions = participants.map((p) => {
      const condition = { conversationId: p.conversationId };
      if (p.deletedAt) {
        condition.createdAt = { $gt: p.deletedAt };
      }
      return condition;
    });

    const match = {
      $or: conversationConditions,
      content: { $regex: keyword, $options: "i" },
      isRevoked: false,
      type: "text",
      deletedBy: { $nin: [currentUserId] },
    };

    const pipeline = buildMessagePipeline({
      match,
      sort: { createdAt: -1 },
      limit,
      currentUserId,
    });

    return await GET_DB()
      .collection(COLLECTION_NAME)
      .aggregate(pipeline)
      .toArray();
  } catch (error) {
    throw error;
  }
};

const updateAttachmentStatusByTempId = async ({ messageId, tempAttachmentId, status, fileUrl, senderId }) => {
  try {
    const filter = { "attachments.tempAttachmentId": tempAttachmentId };
    if (messageId) filter._id = new ObjectId(messageId);
    if (senderId) filter.senderId = String(senderId);

    const updatedMessage = await GET_DB().collection(COLLECTION_NAME).findOneAndUpdate(
      filter,
      {
        $set: { "attachments.$.status": status, "attachments.$.fileUrl": fileUrl },
      },
      { returnDocument: "after" }
    );

    return updatedMessage;
  } catch (error) {
    throw error;
  }
};

const bulkUpdateAttachmentStatuses = async ({ messageId, updates = [] }) => {
  if (!messageId || updates.length === 0) return null;

  const messageObjectId = new ObjectId(messageId);
  const operations = updates.map(({ tempAttachmentId, status, fileUrl }) => ({
    updateOne: {
      filter: {
        _id: messageObjectId,
        "attachments.tempAttachmentId": tempAttachmentId,
      },
      update: {
        $set: {
          "attachments.$.status": status,
          "attachments.$.fileUrl": fileUrl,
        },
      },
    },
  }));

  try {
    return await GET_DB()
      .collection(COLLECTION_NAME)
      .bulkWrite(operations, { ordered: false });
  } catch (error) {
    // Nếu là lỗi bulkWrite, các lệnh hợp lệ khác vẫn đã được ghi xuống DB
    if (error.name === 'MongoBulkWriteError') {
      console.error('Một số attachment cập nhật thất bại:', error.writeErrors);
      return error.result; // Trả về kết quả của các lệnh đã thành công
    }
    throw error;
  }
};

const onGetAllAttachedFiles = async (currentUserId, page = 1, limit = 5) => {
  try {
    const pageNum = Math.max(1, parseInt(page) || 1);
    const limitNum = Math.max(1, parseInt(limit) || 5);
    const skip = (pageNum - 1) * limitNum;

    console.log('page: ', pageNum);
    console.log('limit: ', limitNum);
    console.log('skip: ', skip);


    const result = await GET_DB().collection(COLLECTION_NAME).aggregate([
      {
        $match: {
          senderId: currentUserId,
          type: "file",
          isRevoked: false,
        }
      },
      { $sort: { createdAt: -1 } },
      { $unwind: "$attachments" }, // tách array này thành các phần tử độc lập
      { $match: { "attachments.status": "done" } },
      {
        $facet: { // dùng để chạy song song 2 luồng (data và tính count)
          data: [
            { $skip: skip },
            { $limit: limitNum }
          ],
          totalCount: [
            { $count: "count" }
          ]
        }
      }
    ]).toArray();

    const files = result[0]?.data || [];
    const total = result[0]?.totalCount[0]?.count || 0;
    const totalPages = Math.ceil(total / limitNum);

    return {
      data: files.map((item) => ({
        fileUrl: item.attachments.fileUrl,
        fileName: item.attachments.fileName,
        fileSize: item.attachments.fileSize,
        mimeType: item.attachments.mimeType,
        resourceType: item.attachments.resourceType,
        messageId: item._id,
        conversationId: item.conversationId,
        createdAt: item.createdAt ? new Date(item.createdAt) : null,
      })),
      total,
      totalPages,
      currentPage: pageNum,
    };
  } catch (error) {
    throw error;
  }
};


const countData = async ({ filters = {} } = {}) => {
  return await GET_DB()
    .collection(MESSAGE_MODEL.COLLECTION_MESSAGE_NAME)
    .countDocuments(filters);
};

const aggregateVolumeByTime = async ({
  startDate,
  endDate,
  granularity = "day",
}) => {
  const format = granularity === "hour" ? "%H:00" : "%Y-%m-%d";

  return await GET_DB()
    .collection(MESSAGE_MODEL.COLLECTION_MESSAGE_NAME)
    .aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format,
              date: "$createdAt",
              timezone: "Asia/Ho_Chi_Minh",
            },
          },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();
};

const aggregateStorageUsage = async () => {
  return await GET_DB()
    .collection(MESSAGE_MODEL.COLLECTION_MESSAGE_NAME)
    .aggregate([
      { $match: { "attachments.0": { $exists: true } } },
      { $unwind: "$attachments" },
      { $match: { "attachments.status": "done" } },
      {
        $group: {
          _id: "$attachments.resourceType",
          usedBytes: { $sum: { $ifNull: ["$attachments.fileSize", 0] } },
          filesCount: { $sum: 1 },
        },
      },
    ])
    .toArray();
};

export const MESSAGE_REPOSITORY = {
  createOne,
  findByConversationId,
  findMessageAfterSend,
  updateAttachmentStatus,
  findOne,
  updateOne,
  searchMessages,
  onGetMoreMessages,
  onGetShareMedia,
  onGetShareFiles,
  onGetShareLinks,
  searchMessagesGlobal,
  updateAttachmentStatusByTempId,
  bulkUpdateAttachmentStatuses,
  onGetAllAttachedFiles,
  countData,
  aggregateVolumeByTime,
  aggregateStorageUsage,
};
