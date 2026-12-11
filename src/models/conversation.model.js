import Joi from "joi";
import { backgroundTypes, MAX_UPLOADED_BACKGROUNDS } from "../data/background.data.js";

const COLLECTION_CONVERSATION_NAME = "conversations";

const conversationTypes = {
  DIRECT: "direct",
  GROUP: "group",
};

const conversationStatus = {
  ACTIVE: "active",
  ARCHIVED: "archived",
  DELETED: "deleted",
};

const objectIdSchema = Joi.string()
  .trim()
  .pattern(/^[0-9a-fA-F]{24}$/)
  .message("{{#label}} must be a valid ObjectId");

const pinnedMessageSchema = Joi.object({
  messageId: objectIdSchema.required(),
  attachmentId: objectIdSchema.allow(null).default(null),

  pinnedBy: objectIdSchema.required(),

  pinnedAt: Joi.date()
    .default(() => new Date()),
});

const backgroundSchema = Joi.object({
  type: Joi.string()
    .valid(...Object.values(backgroundTypes))
    .required(),
  backgroundId: objectIdSchema.allow(null).default(null),
  value: Joi.string().trim().min(1).max(1000).required(),
  updatedBy: objectIdSchema.allow(null).default(null),
  updatedAt: Joi.date().default(() => new Date()),
});

const uploadedBackgroundSchema = Joi.object({
  id: Joi.string().trim().required(),
  url: Joi.string().trim().min(1).max(1000).required(),
  uploadedBy: objectIdSchema.required(),
  uploadedAt: Joi.date().default(() => new Date()),
});

const COLLECTION_CONVERSATION_SCHEMA = Joi.object({
  name: Joi.string().trim().allow(null, "").default(null),

  type: Joi.string()
    .valid(...Object.values(conversationTypes))
    .required(),

  avatar: Joi.string().trim().allow(null, "").default(null),

  created_by: Joi.string().required().trim(),

  lastMessageAt: Joi.date().allow(null).default(null),
  lastMessageId: Joi.string().trim().allow(null, "").default(null),

  pinnedMessages: Joi.array()
    .items(pinnedMessageSchema)
    .max(3)
    .unique("messageId")
    .default([]),

  status: Joi.string()
    .valid(...Object.values(conversationStatus))
    .default(conversationStatus.ACTIVE),

  deletedBy: Joi.array()
    .items(Joi.string().trim())
    .default([]),

  background: backgroundSchema.allow(null).default(null),

  uploadedBackgrounds: Joi.array()
    .items(uploadedBackgroundSchema)
    .max(MAX_UPLOADED_BACKGROUNDS)
    .default([]),

  createdAt: Joi.date().default(() => new Date()),
  updatedAt: Joi.date().allow(null).default(null),
});

const validateData = async (data) => {
  const validated = await COLLECTION_CONVERSATION_SCHEMA.validateAsync(data, {
    abortEarly: false,
    stripUnknown: true,
  });
  return validated;
};

export const CONVERSATION_MODEL = {
  COLLECTION_CONVERSATION_NAME,
  COLLECTION_CONVERSATION_SCHEMA,
  validateData,
  conversationTypes,
  conversationStatus,
};