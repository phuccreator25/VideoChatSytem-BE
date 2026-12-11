import { BACKGROUND_ADMIN_SERVICE } from "../../service/admin/backgroundAdmin.service.js";

const onGetData = async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 8));
    const { type, isActive, search } = req.query;
    const filters = {
      ...(type ? { type } : {}),
      ...(isActive === "true"
        ? { isActive: true }
        : isActive === "false"
          ? { isActive: false }
          : {}),
      ...(search ? { search } : {}),
    };

    const data = await BACKGROUND_ADMIN_SERVICE.onGetData({ filters, page, limit });
    return res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
};

const onCreate = async (req, res, next) => {
  try {
    const adminId = req.admin?.id;
    const data = await BACKGROUND_ADMIN_SERVICE.onCreate(req.body, adminId);
    return res.status(201).json({
      data,
    });
  } catch (error) {
    next(error);
  }
};

const onUpdate = async (req, res, next) => {
  try {
    const { id } = req.params;
    const data = await BACKGROUND_ADMIN_SERVICE.onUpdate(id, req.body);
    return res.status(200).json({
      data,
    });
  } catch (error) {
    next(error);
  }
};

const onGetUsage = async (req, res, next) => {
  try {
    const { id } = req.params;
    const data = await BACKGROUND_ADMIN_SERVICE.onGetUsage(id);
    return res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
};

const onDelete = async (req, res, next) => {
  try {
    const { id } = req.params;
    await BACKGROUND_ADMIN_SERVICE.onDelete(id);
    return res.status(200).json({
      message: "Deleted background successfully",
    });
  } catch (error) {
    next(error);
  }
};

export const BACKGROUND_ADMIN_CONTROLLER = {
  onGetData,
  onCreate,
  onUpdate,
  onGetUsage,
  onDelete,
};
