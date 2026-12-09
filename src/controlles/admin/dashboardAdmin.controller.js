import { DASHBOARD_ADMIN_SERVICE } from "../../service/admin/dashboardAdmin.service.js";

const parseForceRefresh = (value) => value === "true" || value === true;

const onGetKPIs = async (req, res, next) => {
  try {
    const { fromDate, toDate, forceRefresh } = req.query;
    const kpis = await DASHBOARD_ADMIN_SERVICE.onGetKPIs({
      fromDate,
      toDate,
      forceRefresh: parseForceRefresh(forceRefresh),
    });

    return res.status(200).json({
      data: kpis,
    });
  } catch (error) {
    next(error);
  }
};

const onGetEngagementVolume = async (req, res, next) => {
  try {
    const { fromDate, toDate, forceRefresh } = req.query;
    const engagementVolume = await DASHBOARD_ADMIN_SERVICE.onGetEngagementVolume({
      fromDate,
      toDate,
      forceRefresh: parseForceRefresh(forceRefresh),
    });

    return res.status(200).json({
      data: engagementVolume,
    });
  } catch (error) {
    next(error);
  }
};

const onGetFeatureAdoption = async (req, res, next) => {
  try {
    const { fromDate, toDate, forceRefresh } = req.query;
    const featureAdoption = await DASHBOARD_ADMIN_SERVICE.onGetFeatureAdoption({
      fromDate,
      toDate,
      forceRefresh: parseForceRefresh(forceRefresh),
    });

    return res.status(200).json({
      data: featureAdoption,
    });
  } catch (error) {
    next(error);
  }
};

const onGetCallStatus = async (req, res, next) => {
  try {
    const { fromDate, toDate, forceRefresh } = req.query;
    const callStatus = await DASHBOARD_ADMIN_SERVICE.onGetCallStatus({
      fromDate,
      toDate,
      forceRefresh: parseForceRefresh(forceRefresh),
    });

    return res.status(200).json({
      data: callStatus,
    });
  } catch (error) {
    next(error);
  }
};

const onGetRecentReports = async (req, res, next) => {
  try {
    const { limit } = req.query;
    const recentReports = await DASHBOARD_ADMIN_SERVICE.onGetRecentReports({
      limit,
    });

    return res.status(200).json({
      data: recentReports,
    });
  } catch (error) {
    next(error);
  }
};

const onGetCloudStorage = async (req, res, next) => {
  try {
    const { forceRefresh } = req.query;
    const cloudStorage = await DASHBOARD_ADMIN_SERVICE.onGetCloudStorage({
      forceRefresh: parseForceRefresh(forceRefresh),
    });

    return res.status(200).json({
      data: cloudStorage,
    });
  } catch (error) {
    next(error);
  }
};

export const DASHBOARD_ADMIN_CONTROLLER = {
  onGetKPIs,
  onGetEngagementVolume,
  onGetFeatureAdoption,
  onGetCallStatus,
  onGetCloudStorage,
  onGetRecentReports,
};
