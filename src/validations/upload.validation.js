// Các định dạng file thực thi / script nguy hiểm bị cấm tuyệt đối
const DISALLOWED_EXTENSIONS = /\.(exe|bat|cmd|sh|php|vbs|scr|dll|iso|jar|msi)$/i;

// Danh sách định dạng ảnh dành riêng cho Upload Avatar
const ALLOWED_AVATAR_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/bmp",
];
const ALLOWED_AVATAR_EXTS = /\.(jpg|jpeg|png|webp|gif|bmp)$/i;

const ALLOWED_MESSAGE_MIMES = [
  // Images (SVG excluded to prevent stored XSS)
  "image/jpeg", "image/png", "image/webp", "image/gif",
  // Videos
  "video/mp4", "video/webm", "video/quicktime",
  // Documents
  "text/plain", "text/csv", "application/pdf",
  "application/msword", // .doc
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
  "application/vnd.ms-excel", // .xls
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.ms-powerpoint", // .ppt
  "application/vnd.openxmlformats-officedocument.presentationml.presentation", // .pptx
  // Archives
  "application/zip", "application/x-zip-compressed", "application/vnd.rar", "application/x-rar-compressed", "application/x-7z-compressed",
  // Audio
  "audio/mpeg", "audio/x-wav", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4", "audio/ogg", "audio/wav"
];

export const MAX_MESSAGE_FILE_SIZE = 1 * 1024 * 1024 * 1024; // 1 GB
export const MAX_AVATAR_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
export const MAX_BACKGROUND_FILE_SIZE = 7 * 1024 * 1024; // 7 MB
export const MAX_MESSAGE_FILE_COUNT = 20;

export const validateFileCount = (fileList = [], type = "message") => {
  if (type === "message" && fileList.length > MAX_MESSAGE_FILE_COUNT) {
    throw new Error(`Maximum allowed files to upload is ${MAX_MESSAGE_FILE_COUNT} per request`);
  }
  if (type === "background" && fileList.length !== 1) {
    throw new Error("You can only upload 1 background image at a time");
  }
};

export const validateUploadFile = (file, type) => {
  const fileName = (file?.fileName || file?.name || "").trim();
  if (!file || !fileName) {
    throw new Error("Invalid file metadata");
  }

  const mimeType = (file.mimeType || file.type || "").toLowerCase();
  const fileSize = Number(file.fileSize || file.size || 0);

  if (DISALLOWED_EXTENSIONS.test(fileName)) {
    throw new Error(`File "${fileName}" uses a restricted format and cannot be uploaded`);
  }

  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    throw new Error(`Invalid file size for "${fileName}"`);
  }

  const maxAllowedSize =
    type === "background"
      ? MAX_BACKGROUND_FILE_SIZE
      : type === "avatar"
      ? MAX_AVATAR_FILE_SIZE
      : MAX_MESSAGE_FILE_SIZE;
  if (fileSize > maxAllowedSize) {
    const limitText =
      type === "background" ? "7MB" : type === "avatar" ? "5MB" : "1GB";
    throw new Error(`File size of "${fileName}" exceeds the allowed limit (${limitText})`);
  }

  if (type === "avatar" || type === "background") {
    if (!ALLOWED_AVATAR_EXTS.test(fileName) || (mimeType && !ALLOWED_AVATAR_MIMES.includes(mimeType))) {
      const label = type === "background" ? "Background" : "Avatar";
      throw new Error(`${label} must be an image format (JPG, PNG, WEBP, GIF, BMP)`);
    }
  }

  if (type === "message" && mimeType) {
    const isSafeImage = mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
    const isAllowed =
      ALLOWED_MESSAGE_MIMES.includes(mimeType) ||
      isSafeImage ||
      mimeType.startsWith("video/") ||
      mimeType.startsWith("audio/");

    if (!isAllowed) {
      throw new Error(`File format "${fileName}" (${mimeType}) is not supported`);
    }
  }
};
