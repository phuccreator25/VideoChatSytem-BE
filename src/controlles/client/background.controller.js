import { BACKGROUND_SERVICE } from "../../service/client/background.service.js";

const onGetPresets = async (req, res, next) => {
  try {
    const { type } = req.query;
    const data = await BACKGROUND_SERVICE.onGetPresets({
      ...(type ? { type } : {}),
    });

    return res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
};

const onUpdateBackground = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const currentUserId = req.user.id;

    const data = await BACKGROUND_SERVICE.onUpdateBackground({
      conversationId,
      currentUserId,
      payload: req.body,
    });

    return res.status(200).json({
      message: "Updated conversation background successfully",
      data,
    });
  } catch (error) {
    next(error);
  }
};

const onUploadBackground = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const currentUserId = req.user.id;
    const { url } = req.body;

    const data = await BACKGROUND_SERVICE.onUploadBackground({
      conversationId,
      currentUserId,
      url,
    });

    return res.status(201).json({
      message: "Uploaded conversation background successfully",
      data,
    });
  } catch (error) {
    next(error);
  }
};

const onDeleteUploadedBackground = async (req, res, next) => {
  try {
    const { conversationId, bgId } = req.params;
    const currentUserId = req.user.id;

    const data = await BACKGROUND_SERVICE.onDeleteUploadedBackground({
      conversationId,
      currentUserId,
      bgId,
    });

    return res.status(200).json({
      message: "Deleted uploaded background successfully",
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const BACKGROUND_CONTROLLER = {
  onGetPresets,
  onUpdateBackground,
  onUploadBackground,
  onDeleteUploadedBackground,
};
