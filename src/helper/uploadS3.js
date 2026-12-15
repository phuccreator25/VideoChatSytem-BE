import { S3Client, PutObjectCommand, CreateMultipartUploadCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, UploadPartCommand, CopyObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import env from "../config/env.js";

const BUCKET_NAME = env.S3_BUCKET;
const REGION = env.S3_REGION;
const signedUrlExpireSeconds = 60 * 30;

const s3Client = new S3Client({
  region: REGION,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  },
});

const buildS3Key = ({
  folder = "",
  userId = "",
  tempAttachmentId = "",
  filename = "",
  uploadSessionId = null,
} = {}) => {
  if (folder.startsWith("backgrounds") || folder.startsWith("media/backgrounds")) {
    const prefix = tempAttachmentId || Date.now();
    return `${folder}/${prefix}_${filename}`;
  }

  if (tempAttachmentId) {
    return `${folder}/${tempAttachmentId}_${filename}`;
  }

  if (uploadSessionId) {
    return `${folder}/${uploadSessionId}/${filename}`;
  }

  return `${folder}/${userId}`;
};

const onGetUrlByKey = (s3Key = "") => {
  if (!s3Key) return null;
  const encodedKey = s3Key.split("/").map(encodeURIComponent).join("/");
  return `https://${env.CLOUDFRONT_DOMAIN}/${encodedKey}`;
};

const DEFAULT_CACHE_CONTROL = "public, max-age=31536000, immutable";

const onGeneratePresignURL = async ({ folder = "", userId = "", tempAttachmentId = "", filename = "", mimeType = "", uploadSessionId = null } = {}) => {
  const s3Key = buildS3Key({ folder, userId, tempAttachmentId, filename, uploadSessionId });

  const command = new PutObjectCommand({
    Bucket: BUCKET_NAME,
    Key: s3Key,
    ContentType: mimeType,
    CacheControl: DEFAULT_CACHE_CONTROL,
  });

  const url = await getSignedUrl(s3Client, command, {
    expiresIn: signedUrlExpireSeconds,
  });

  return { url, fileName: s3Key, s3Key, publicUrl: onGetUrlByKey(s3Key) };
};

const onGenerateMultiPartUploadURL = async ({ folder = "", userId = "", tempAttachmentId = "", filename = "", mimeType = "" } = {}) => {
  const s3Key = buildS3Key({ folder, userId, tempAttachmentId, filename });

  const command = new CreateMultipartUploadCommand({
    Bucket: BUCKET_NAME,
    Key: s3Key,
    ContentType: mimeType,
    CacheControl: DEFAULT_CACHE_CONTROL,
  });

  const res = await s3Client.send(command);

  return { uploadId: res.UploadId, s3Key };
};

const onGeneratePartPresignedURL = async ({ s3Key, uploadId, partNumber }) => {
  const command = new UploadPartCommand({
    Bucket: BUCKET_NAME,
    Key: s3Key,
    UploadId: uploadId,
    PartNumber: Number(partNumber),
  });

  const url = await getSignedUrl(s3Client, command, {
    expiresIn: signedUrlExpireSeconds,
  });

  return { url, presignedUrl: url };
};

const onGetURL = (type, userId = "", tempAttachmentId = "", filename = "", uploadSessionId = null, conversationId = null) => {
  if (type === "avatar" && !userId) return null;
  if (type !== "avatar" && !filename) return null;
  if (type === "reports" && !uploadSessionId) return null;

  const folder =
    type === "avatar"
      ? "media/avatars"
      : type === "background"
        ? (conversationId ? `media/backgrounds/conversation/${conversationId}` : "media/backgrounds/admin")
        : uploadSessionId
          ? "media/reports"
          : "media/messageFiles";

  const s3Key = buildS3Key({ folder, userId, tempAttachmentId, filename, uploadSessionId });
  const baseUrl = onGetUrlByKey(s3Key);
  // Thêm date vào để tránh việc cache data image cũ của user 
  // bởi vì fileName dùng cố định userId nên sẽ không thay đổi khi update avatar
  return type === "avatar" ? `${baseUrl}?v=${Date.now()}` : baseUrl;
};

const onCompleteMultipart = async ({ uploadId, s3Key, parts }) => {
  try {
    const command = new CompleteMultipartUploadCommand({
      Bucket: BUCKET_NAME,
      Key: s3Key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: parts.sort((a, b) => a.PartNumber - b.PartNumber),
      },
    });

    const result = await s3Client.send(command);

    return result;
  } catch (error) {
    console.error("Error completing multipart upload:", error);
    throw error;
  }
};

const onMoveFile = async ({ tempKeys = [], ticketId = '' }) => {
  if (!tempKeys.length || !ticketId) return [];

  const permanentKeys = await Promise.all(
    tempKeys.map(async (tempKey) => {
      const originalFileName = decodeURIComponent(tempKey.split('/').pop());
      const permanentKey = `media/reports/${ticketId}/${originalFileName}`;

      await s3Client.send(
        new CopyObjectCommand({
          Bucket: BUCKET_NAME,
          CopySource: encodeURI(`${BUCKET_NAME}/${tempKey}`),
          Key: permanentKey,
        })
      );

      return permanentKey;
    })
  );

  // Dọn file tạm trên S3 bằng 1 batch request sau khi đã copy xong toàn bộ
  s3Client
    .send(
      new DeleteObjectsCommand({
        Bucket: BUCKET_NAME,
        Delete: {
          Objects: tempKeys.map((Key) => ({ Key })),
          Quiet: true,
        },
      })
    )
    .catch((err) => console.error("Cleanup temp S3 objects failed:", err));

  return permanentKeys;
};

const onDeleteFile = async ({ ticketId = '', evidenceAttachments = [] }) => {
  if (!ticketId || !evidenceAttachments?.length) return [];

  const keysToDelete = evidenceAttachments.flatMap((tempKey) => {
    const extractedKey = extractS3KeyFromUrl(tempKey);
    if (
      extractedKey &&
      (extractedKey.startsWith(`media/reports/${ticketId}/`) ||
        extractedKey.startsWith(`reports/${ticketId}/`))
    ) {
      return [{ Key: extractedKey }];
    }

    const originalFileName = decodeURIComponent(String(tempKey).split('/').pop() || '');
    if (!originalFileName) return [];
    return [{ Key: `media/reports/${ticketId}/${originalFileName}` }];
  });

  if (keysToDelete.length === 0) return [];

  await s3Client.send(
    new DeleteObjectsCommand({
      Bucket: BUCKET_NAME,
      Delete: {
        Objects: keysToDelete,
        Quiet: true,
      },
    })
  );

  return keysToDelete.map((item) => item.Key);
};

//Delete cho Background
const extractS3KeyFromUrl = (fileUrl = "") => {
  if (!fileUrl || typeof fileUrl !== "string") return null;
  try {
    const parsed = new URL(fileUrl);
    const allowedHosts = new Set([
      `${env.S3_BUCKET}.s3.${env.S3_REGION}.amazonaws.com`,
      ...(env.CLOUDFRONT_DOMAIN ? [env.CLOUDFRONT_DOMAIN.replace(/^https?:\/\//, "").replace(/\/+$/, "")] : []),
    ]);
    if (!allowedHosts.has(parsed.hostname)) return null;
    const rawKey = parsed.pathname.replace(/^\/+/, "");
    return rawKey
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
  } catch {
    return null;
  }
};

const onDeleteByUrls = async (urls = [], allowedPrefix = "") => {
  if (!Array.isArray(urls) || urls.length === 0) return [];

  const prefixes = Array.isArray(allowedPrefix)
    ? allowedPrefix.filter(Boolean)
    : allowedPrefix
      ? [allowedPrefix]
      : [];

  const keysToDelete = urls
    .map((url) => extractS3KeyFromUrl(url))
    .filter((key) => Boolean(key) && (prefixes.length === 0 || prefixes.some((prefix) => key.startsWith(prefix))))
    .map((Key) => ({ Key }));

  if (keysToDelete.length === 0) return [];

  await s3Client.send(
    new DeleteObjectsCommand({
      Bucket: BUCKET_NAME,
      Delete: {
        Objects: keysToDelete,
        Quiet: true,
      },
    })
  );

  return keysToDelete.map((item) => item.Key);
};

export const UPLOAD_S3 = {
  onGeneratePresignURL,
  onGenerateMultiPartUploadURL,
  onGeneratePartPresignedURL,
  onGetURL,
  onGetUrlByKey,
  onCompleteMultipart,
  onMoveFile,
  onDeleteFile,
  onDeleteByUrls
};
