import { Router } from "express";
import { authMiddleware } from "../../middleware/authMiddleware.js";
import { BACKGROUND_CONTROLLER } from "../../controlles/client/background.controller.js";

const backgroundRouter = Router();

backgroundRouter.get(
  "/conversations/backgrounds/presets",
  authMiddleware,
  BACKGROUND_CONTROLLER.onGetPresets
);

backgroundRouter.put(
  "/conversations/:conversationId/background",
  authMiddleware,
  BACKGROUND_CONTROLLER.onUpdateBackground
);

backgroundRouter.post(
  "/conversations/:conversationId/background/upload",
  authMiddleware,
  BACKGROUND_CONTROLLER.onUploadBackground
);

backgroundRouter.delete(
  "/conversations/:conversationId/background/uploaded/:bgId",
  authMiddleware,
  BACKGROUND_CONTROLLER.onDeleteUploadedBackground
);

export default backgroundRouter;
