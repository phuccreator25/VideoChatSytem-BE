import { Router } from "express";
import { BACKGROUND_ADMIN_CONTROLLER } from "../../controlles/admin/backgroundAdmin.controller.js";
import { UPLOAD_CONTROLLER } from "../../controlles/client/upload.controller.js";
import { authAdminMiddleware } from "../../middleware/authMiddleware.js";

const backgroundAdminRoutes = Router();

backgroundAdminRoutes.get("/admin/backgrounds", authAdminMiddleware, BACKGROUND_ADMIN_CONTROLLER.onGetData);

backgroundAdminRoutes.post("/admin/backgrounds", authAdminMiddleware, BACKGROUND_ADMIN_CONTROLLER.onCreate);

backgroundAdminRoutes.post("/admin/backgrounds/presigned-url", authAdminMiddleware, UPLOAD_CONTROLLER.onPresignUrl);

backgroundAdminRoutes.put("/admin/backgrounds/:id", authAdminMiddleware, BACKGROUND_ADMIN_CONTROLLER.onUpdate);

backgroundAdminRoutes.get("/admin/backgrounds/:id/usage", authAdminMiddleware, BACKGROUND_ADMIN_CONTROLLER.onGetUsage);

backgroundAdminRoutes.delete("/admin/backgrounds/:id", authAdminMiddleware, BACKGROUND_ADMIN_CONTROLLER.onDelete);

export default backgroundAdminRoutes;
