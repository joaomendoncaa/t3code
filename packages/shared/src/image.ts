// Match PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES so unsupported images remain sendable as files.
const IMAGE_MIME_TYPE_BY_EXTENSION = new Map([
  ["gif", "image/gif"],
  ["jfif", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

const SUPPORTED_IMAGE_MIME_TYPES = new Set(IMAGE_MIME_TYPE_BY_EXTENSION.values());

export const GENERIC_MIME_TYPES = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  // macOS and Windows label TypeScript `.ts` files as MPEG transport streams, which browsers can't play.
  "video/mp2t",
  "video/vnd.dlna.mpeg-tts",
]);

export function isSvgAttachment(attachment: {
  readonly name: string;
  readonly mimeType: string;
}): boolean {
  const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    mimeType === "image/svg+xml" ||
    ((mimeType === "" || GENERIC_MIME_TYPES.has(mimeType)) && /\.svg$/i.test(attachment.name))
  );
}

/** Finder, some browsers and some file providers omit or generalize the MIME type of HEIC photos. */
export function isHeicImage(attachment: {
  readonly name: string;
  readonly mimeType: string;
}): boolean {
  const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    mimeType === "image/heic" ||
    mimeType === "image/heif" ||
    ((mimeType === "" || GENERIC_MIME_TYPES.has(mimeType)) && /\.hei[cf]$/i.test(attachment.name))
  );
}

/** Enough to hold any format's end marker, so callers only read a file's tail. */
export const IMAGE_END_MARKER_BYTES = 64;

const PNG_IEND_CHUNK = [0x49, 0x45, 0x4e, 0x44] as const;
const JPEG_END = [0xff, 0xd9] as const;
const GIF_TRAILER = 0x3b;

/**
 * Whether an image's last bytes carry its format's end marker. A cut-off upload still decodes, as a
 * partial picture, so nothing rejects it before the provider fails the whole turn over it.
 * Formats without a required end marker pass: only a definite truncation is reported.
 */
export function imageTailIsComplete(mimeType: string, tail: Uint8Array): boolean {
  switch (mimeType.split(";", 1)[0]?.trim().toLowerCase()) {
    case "image/png": {
      // Every PNG ends with the IEND chunk and its fixed 4-byte CRC.
      const chunkType = tail.length - 8;
      return (
        chunkType >= 0 && PNG_IEND_CHUNK.every((byte, index) => tail[chunkType + index] === byte)
      );
    }
    case "image/jpeg":
      // JPEG scan data never carries an unstuffed 0xFF, so EOI is only a real marker.
      for (let index = tail.length - 2; index >= 0; index -= 1) {
        if (tail[index] === JPEG_END[0] && tail[index + 1] === JPEG_END[1]) return true;
      }
      return false;
    case "image/gif":
      return tail[tail.length - 1] === GIF_TRAILER;
    default:
      return true;
  }
}

export function imageMimeType(attachment: {
  readonly name: string;
  readonly mimeType: string;
}): string | null {
  const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mimeType === "image/jpg") return "image/jpeg";
  if (SUPPORTED_IMAGE_MIME_TYPES.has(mimeType)) return mimeType;
  if (mimeType.startsWith("image/")) return null;
  // Infer from filenames only for missing or generic MIME types; extensions must not override a definite type.
  if (mimeType !== "" && !GENERIC_MIME_TYPES.has(mimeType)) return null;
  const dotIndex = attachment.name.lastIndexOf(".");
  return dotIndex < 0
    ? null
    : (IMAGE_MIME_TYPE_BY_EXTENSION.get(
        attachment.name
          .slice(dotIndex + 1)
          .trim()
          .toLowerCase(),
      ) ?? null);
}

// Providers reject an image whose declared type disagrees with its bytes, and the image stays in thread history.
export function imageMimeTypeFromBytes(bytes: Uint8Array): string | null {
  const startsWith = (signature: readonly number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  )
    return "image/gif";
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8))
    return "image/webp";
  return null;
}
