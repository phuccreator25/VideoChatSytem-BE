import { ObjectId } from "mongodb";
import { CONVERSATION_PARTICIPANT_REPOSITORY } from "../repository/conversationParticipant.repository.js";

/**
 * Verify that `userId` is an active participant (`leftAt: null`) of `conversationId`.
 * @param {string} conversationId
 * @param {string} userId
 * @returns {Promise<object>}
 */
export const verifyActiveParticipant = async (conversationId, userId) => {
  if (!conversationId || !ObjectId.isValid(String(conversationId))) {
    throw new Error("Invalid conversationId");
  }
  if (!userId) {
    throw new Error("Unauthorized user");
  }

  const participant = await CONVERSATION_PARTICIPANT_REPOSITORY.findOne({
    conversationId: String(conversationId),
    userId: String(userId),
    leftAt: null,
  });

  if (!participant) {
    throw new Error("You are not a participant of this conversation");
  }

  return participant;
};
