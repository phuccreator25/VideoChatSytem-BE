import { emitCallReconnect, emitCallReconnectAnswer } from "../../emitters/call.emiter.js";

export const handleCallReconnect = (io, socket, data) => {
  const { conversationId, calleeId, callerId, offer } = data;
  const actingUserId = socket.userId;

  if (!actingUserId || !conversationId || !calleeId || !callerId || !offer) return;
  if (String(actingUserId) !== String(callerId)) return;

  emitCallReconnect(calleeId, { conversationId, calleeId, callerId, offer });
};  

export const handleCallReconnectAnswer = (io, socket, data) => {
  const {conversationId, calleeId, callerId, answer} = data;
  const actingUserId = socket.userId;

  if (!actingUserId || !conversationId || !calleeId || !callerId || !answer) return;
  if (String(actingUserId) !== String(calleeId)) return;

  emitCallReconnectAnswer(callerId, {conversationId, calleeId, callerId, answer})
}