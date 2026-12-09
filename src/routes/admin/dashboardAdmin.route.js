import { Router } from "express";
import { authAdminMiddleware } from "../../middleware/authMiddleware.js";
import { DASHBOARD_ADMIN_CONTROLLER } from "../../controlles/admin/dashboardAdmin.controller.js";

const dashboardAdminRoutes = Router();

dashboardAdminRoutes.get("/admin/dashboard/kpis", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetKPIs);
dashboardAdminRoutes.get("/admin/dashboard/engagement-volume", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetEngagementVolume);
dashboardAdminRoutes.get("/admin/dashboard/feature-adoption", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetFeatureAdoption);
dashboardAdminRoutes.get("/admin/dashboard/call-status", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetCallStatus);
dashboardAdminRoutes.get("/admin/dashboard/cloud-storage", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetCloudStorage);
dashboardAdminRoutes.get("/admin/dashboard/recent-reports", authAdminMiddleware, DASHBOARD_ADMIN_CONTROLLER.onGetRecentReports);

export default dashboardAdminRoutes;
