import { GET_DB } from "../config/database.js";
import { CHAT_BACKGROUND_MODEL } from "../models/chatBackground.model.js";

const findOne = async (filters = {}) => {
  return await GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .findOne(filters);
};

const findMany = async (filters = {}, options = {}) => {
  let cursor = GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .find(filters);

  if (options.sort) {
    cursor = cursor.sort(options.sort);
  }

  if (typeof options.skip === "number" && options.skip > 0) {
    cursor = cursor.skip(options.skip);
  }

  if (typeof options.limit === "number" && options.limit > 0) {
    cursor = cursor.limit(options.limit);
  }

  return await cursor.toArray();
};

const countDocuments = async (filters = {}) => {
  return await GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .countDocuments(filters);
};

const createOne = async (data) => {
  const dataValidate = await CHAT_BACKGROUND_MODEL.validateData(data);
  return await GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .insertOne(dataValidate);
};

const updateOne = async (filters, updatedData) => {
  return await GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .findOneAndUpdate(
      filters,
      {
        $set: {
          ...updatedData,
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" }
    );
};

const deleteOne = async (filters) => {
  return await GET_DB()
    .collection(CHAT_BACKGROUND_MODEL.COLLECTION_CHAT_BACKGROUND_NAME)
    .deleteOne(filters);
};

export const CHAT_BACKGROUND_REPOSITORY = {
  findOne,
  findMany,
  countDocuments,
  createOne,
  updateOne,
  deleteOne,
};
