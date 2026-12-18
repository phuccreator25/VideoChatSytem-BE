import { UPLOAD_SERVICE } from "../../service/client/upload.service.js";

const onPresignUrl = async (req, res, next) => {
  try {
    const { files, type, conversationId } = req.body; //conversationId dùng cho type Background
    const userId = req.user?.id || req.admin?.id;
    const isAdmin = Boolean(req.admin?.id);

    const response = await UPLOAD_SERVICE.onPresignURL({ files, type, userId, conversationId, isAdmin });
    return res.status(200).json({ success: true, data: response });
  } catch (error) {
    next(error);
  }
};

const onUpdateStatus = async (req, res, next) => {
  try {
    const { messageId, tempMessageId, successAttachmentIds, failedAttachmentIds } = req.body;
    const currentUserId = req.user?.id;

    const response = await UPLOAD_SERVICE.onUpdateStatus({
      messageId,
      tempMessageId,
      successAttachmentIds,
      failedAttachmentIds,
      currentUserId,
    });
    return res.status(200).json({ success: true, data: response });
  } catch (error) {
    next(error);
  }
};

const onCompleteMultipart = async (req, res, next) => {
  try {
    const { uploadId, s3Key, parts } = req.body;
    const currentUserId = req.user?.id;

    const response = await UPLOAD_SERVICE.onCompleteMultipart({ uploadId, s3Key, parts, currentUserId });
    return res.status(200).json({ success: true, data: response });
  } catch (error) {
    next(error);
  }
};

const onCancelBeacon = async (req, res, next) => {
  try {
    const { failedAttachmentIds } = req.body || {};
    const currentUserId = req.user?.id;

    await UPLOAD_SERVICE.onCancelBeacon({ failedAttachmentIds, currentUserId });

    return res.status(200).json({ success: true });
  } catch (error) {
    next(error);
  }
};

export const UPLOAD_CONTROLLER = { onPresignUrl, onUpdateStatus, onCompleteMultipart, onCancelBeacon };