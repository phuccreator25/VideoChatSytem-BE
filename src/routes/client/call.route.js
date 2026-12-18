import { Router } from "express";
import { CALL_CONTROLLER } from "../../controlles/client/call.controller.js";
import { authMiddleware } from "../../middleware/authMiddleware.js";
import { internalAuthMiddleware } from "../../middleware/internalAuthMiddleware.js";

const callRouter = Router()

callRouter.get('/calls/turn-credentials', authMiddleware, CALL_CONTROLLER.onGetTurnCredentials)

callRouter.post('/calls/end-call', authMiddleware, CALL_CONTROLLER.onEndCall)

callRouter.post('/calls/accept-call', authMiddleware, CALL_CONTROLLER.onAcceptCall)

callRouter.post('/calls/generate-summary', authMiddleware, CALL_CONTROLLER.onGenerateCallAISummary)

callRouter.post('/calls/query-chat', authMiddleware, CALL_CONTROLLER.onQueryChat)

callRouter.post('/calls/:callId/vector-status', internalAuthMiddleware, CALL_CONTROLLER.updateVectorStatus)

callRouter.get('/calls/pending-vector', internalAuthMiddleware, CALL_CONTROLLER.onGetPendingVectorCalls)


export default callRouter
