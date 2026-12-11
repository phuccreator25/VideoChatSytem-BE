import Joi from "joi";
import { backgroundTypes } from "../data/background.data.js";

const COLLECTION_CHAT_BACKGROUND_NAME = "chat_backgrounds";

const COLLECTION_CHAT_BACKGROUND_SCHEMA = Joi.object({
  name: Joi.string().trim().min(1).max(80).required(),

  type: Joi.string()
    .valid(...Object.values(backgroundTypes))
    .required(),

  value: Joi.string().trim().min(1).max(1000).required(),

  isActive: Joi.boolean().default(true),

  createdBy: Joi.string().trim().allow(null).default(null),

  createdAt: Joi.date().default(() => new Date()),
  updatedAt: Joi.date().allow(null).default(null),
});

const validateData = async (data) => {
  return await COLLECTION_CHAT_BACKGROUND_SCHEMA.validateAsync(data, {
    abortEarly: false,
    stripUnknown: true,
  });
};

export const CHAT_BACKGROUND_MODEL = {
  COLLECTION_CHAT_BACKGROUND_NAME,
  COLLECTION_CHAT_BACKGROUND_SCHEMA,
  backgroundTypes,
  validateData,
};
