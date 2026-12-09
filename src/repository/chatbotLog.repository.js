import { GET_DB } from "../config/database.js";
import { CHATBOT_LOG_MODEL } from "../models/chatbotLog.model.js";

const createOne = async (data, session = null) => {
  const validData = await CHATBOT_LOG_MODEL.validateData(data);
  return await GET_DB()
    .collection(CHATBOT_LOG_MODEL.COLLECTION_CHATBOT_LOG_NAME)
    .insertOne(validData, { session });
};

const countData = async ({ filters = {} } = {}) => {
  return await GET_DB()
    .collection(CHATBOT_LOG_MODEL.COLLECTION_CHATBOT_LOG_NAME)
    .countDocuments(filters);
};

export const CHATBOT_LOG_REPOSITORY = {
  createOne,
  countData,
};
