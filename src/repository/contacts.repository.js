import { ObjectId } from "mongodb";
import { GET_DB } from "../config/database.js";
import { CONTACT_MODEL } from "../models/contact.model.js";
import { USER_MODEL } from "../models/user.model.js";
import { BLOCK_MODEL } from "../models/block.model.js";
import { DEVICE_SESSION_MODEL } from "../models/deviceSession.model.js";

const createOne = async (payload, session = null) => {
  const dataValid = await CONTACT_MODEL.validateData(payload);
  const options = session ? { session } : undefined;

  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .insertOne(dataValid, options);
};

const findByUserId = async (ownerId) => {
  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .find({ ownerId })
    .toArray();
};

const findContactItem = async (ownerId, targetUserId, session = null) => {
  const options = session ? { session } : undefined;
  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .findOne({
      ownerId,
      contactUserId: targetUserId,
    }, options);
};


const findMany = async (currentUserId) => {
  const contacts = await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .aggregate([
      {
        $match: {
          ownerId: currentUserId,
        },
      },
      {
        $lookup: {
          from: USER_MODEL.COLECTION_USER_NAME,
          let: { friendUserId: "$contactUserId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ["$_id", { $toObjectId: "$$friendUserId" }],
                },
              },
            },
            {
              $project: {
                _id: 1,
                fullname: 1,
                avatar: 1,
                email: 1,
              },
            },
          ],
          as: "friendInfo",
        },
      },
      {
        $unwind: {
          path: "$friendInfo",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $lookup: {
          from: BLOCK_MODEL.COLLECTION_BLOCK_NAME,
          let: {
            currentUserId: "$ownerId",
            friendUserId: "$contactUserId",
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$blockerId", "$$currentUserId"] },
                    { $eq: ["$blockedId", "$$friendUserId"] },
                    { $eq: ["$status", BLOCK_MODEL.blockStatus.BLOCKED] },
                  ],
                },
              },
            },
            { $limit: 1 },
            {
              $project: {
                _id: 1,
              },
            },
          ],
          as: "blockInfo",
        },
      },
      {
        $addFields: {
          isBlocked: {
            $gt: [{ $size: "$blockInfo" }, 0],
          },
        },
      },
      {
        $project: {
          _id: 1,
          userId: "$contactUserId",
          fullname: "$friendInfo.fullname",
          avatar: "$friendInfo.avatar",
          nickname: 1,
          email: "$friendInfo.email",
          addedAt: 1,
          isBlocked: 1,
        },
      },
    ])
    .toArray();

  return contacts.sort((a, b) => {
    const nameA =
      (a.nickname && a.nickname.trim()) ||
      (a.fullname && a.fullname.trim()) ||
      "";
    const nameB =
      (b.nickname && b.nickname.trim()) ||
      (b.fullname && b.fullname.trim()) ||
      "";

    return nameA.localeCompare(nameB, "vi", {
      sensitivity: "base",
    });
  });
};

const updateOne = async ({ filter, data }) => {
  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .findOneAndUpdate(
      {
        ownerId: filter.ownerId,
        contactUserId: filter.contactUserId,
      },
      {
        $set: {
          nickname: data.nickname,
          updatedAt: new Date(),
        },
      },
      {
        returnDocument: "after",
      }
    );
};

const deleteOne = async ({ ownerId, contactUserId }, session = null) => {
  const options = session ? { session } : undefined;
  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .deleteOne({
      ownerId,
      contactUserId,
    }, options);
};

const findContactDetails = async (ownerId, targetUserId) => {
  const result = await GET_DB()
    .collection(USER_MODEL.COLECTION_USER_NAME)
    .aggregate([
      {
        $match: {
          $expr: {
            $eq: ["$_id", { $toObjectId: targetUserId }]
          }
        }
      },
      {
        $lookup: {
          from: CONTACT_MODEL.COLLECTION_CONTACT_NAME,
          let: { friendUserId: { $toString: "$_id" } },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$ownerId", ownerId] },
                    { $eq: ["$contactUserId", "$$friendUserId"] }
                  ]
                }
              }
            },
            {
              $project: {
                nickname: 1
              }
            }
          ],
          as: "contactInfo"
        }
      },
      {
        $unwind: {
          path: "$contactInfo",
          preserveNullAndEmptyArrays: true
        }
      },
      {
        $project: {
          _id: 0,
          userId: { $toString: "$_id" },
          fullname: "$fullname",
          avatar: "$avatar",
          nickname: { $ifNull: ["$contactInfo.nickname", null] },
          email: "$email"
        }
      }
    ])
    .toArray();
  return result[0] || null;
};

const searchContacts = async (currentUserId, keyword, limit = 10, excludeUserIds = []) => {
  const searchRegex = new RegExp(keyword.trim(), "i");

  const match = {
    ownerId: currentUserId,
  }
  
  if (excludeUserIds && excludeUserIds.length > 0) {
    match.contactUserId = { $nin: excludeUserIds }
  }

  return await GET_DB()
    .collection(CONTACT_MODEL.COLLECTION_CONTACT_NAME)
    .aggregate([
      {
        $match: match,
      },
      {
        $lookup: {
          from: USER_MODEL.COLECTION_USER_NAME,
          let: { friendUserId: "$contactUserId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ["$_id", { $toObjectId: "$$friendUserId" }],
                },
              },
            },
            {
              $project: {
                _id: 1,
                fullname: 1,
                avatar: 1,
              },
            },
          ],
          as: "friendInfo",
        },
      },
      {
        $unwind: {
          path: "$friendInfo",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $match: {
          $or: [
            { nickname: { $regex: searchRegex } },
            { "friendInfo.fullname": { $regex: searchRegex } },
          ],
        },
      },
      {
        $limit: limit,
      },
      {
        $project: {
          _id: 0,
          userId: "$contactUserId",
          name: {
            $cond: {
              if: {
                $and: [
                  { $ne: ["$nickname", null] },
                  { $gt: [{ $strLenCP: { $trim: { input: "$nickname" } } }, 0] },
                ],
              },
              then: "$nickname",
              else: "$friendInfo.fullname",
            },
          },
          avatar: "$friendInfo.avatar",
        },
      },
    ])
    .toArray();
};

export const CONTACTS_REPOSITORY = {
  createOne,
  findByUserId,
  findContactItem,
  findMany,
  updateOne,
  deleteOne,
  findContactDetails,
  searchContacts,
};