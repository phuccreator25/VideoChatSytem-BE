import Joi from "joi";

const COLLECTION_CHATBOT_LOG_NAME = "chatbot_logs";

const COLLECTION_CHATBOT_LOG_SCHEMA = Joi.object({
  userId: Joi.string().required().trim(),
  question: Joi.string().trim().allow(null, "").default(null),
  status: Joi.string().valid("success", "failed").default("success"),
  createdAt: Joi.date().default(() => new Date()),
});

const validateData = async (data) => {
  return await COLLECTION_CHATBOT_LOG_SCHEMA.validateAsync(data, {
    abortEarly: false,
    stripUnknown: true,
  });
};

export const CHATBOT_LOG_MODEL = {
  COLLECTION_CHATBOT_LOG_NAME,
  COLLECTION_CHATBOT_LOG_SCHEMA,
  validateData,
};
