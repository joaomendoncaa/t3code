import { describe, expect, it } from "vite-plus/test";

import { imageTailIsComplete, imageMimeType, isSvgAttachment } from "./image.ts";

const PNG_IEND = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

function tailOf(...bytes: number[]): Uint8Array {
  return Uint8Array.from(bytes);
}

describe("imageTailIsComplete", () => {
  it("tells a complete PNG from one cut mid-stream", () => {
    expect(imageTailIsComplete("image/png", tailOf(1, 2, 3, ...PNG_IEND))).toBe(true);
    expect(imageTailIsComplete("image/png", tailOf(1, 2, 3, ...PNG_IEND.slice(0, 6)))).toBe(false);
  });

  it("finds the JPEG end marker even when the encoder padded after it", () => {
    expect(imageTailIsComplete("image/jpeg", tailOf(0x11, 0xff, 0xd9, 0, 0))).toBe(true);
    expect(imageTailIsComplete("image/jpeg", tailOf(0x11, 0x22, 0x33))).toBe(false);
  });

  it("requires the GIF trailer", () => {
    expect(imageTailIsComplete("image/gif", tailOf(0x00, 0x3b))).toBe(true);
    expect(imageTailIsComplete("image/gif", tailOf(0x00, 0x00))).toBe(false);
  });

  it("passes formats it cannot judge", () => {
    expect(imageTailIsComplete("image/webp", tailOf(0, 0))).toBe(true);
    expect(imageTailIsComplete("image/heic", tailOf(0, 0))).toBe(true);
    expect(imageTailIsComplete("", tailOf(0, 0))).toBe(true);
  });

  it("reads the media type without its parameters", () => {
    expect(imageTailIsComplete("IMAGE/PNG; charset=binary", tailOf(...PNG_IEND))).toBe(true);
  });
});

describe("isSvgAttachment", () => {
  it("recognizes SVG previews without promoting them to provider images", () => {
    for (const mimeType of [
      "image/svg+xml",
      "IMAGE/SVG+XML; charset=utf-8",
      "",
      "application/octet-stream",
    ]) {
      const attachment = { name: "diagram.SVG", mimeType };
      expect(isSvgAttachment(attachment)).toBe(true);
      expect(imageMimeType(attachment)).toBeNull();
    }
    expect(isSvgAttachment({ name: "diagram.svg", mimeType: "application/pdf" })).toBe(false);
    expect(isSvgAttachment({ name: "photo.png", mimeType: "image/png" })).toBe(false);
  });
});

describe("imageMimeType", () => {
  it("infers JPEG for a .jfif photo with missing or generic metadata", () => {
    expect(imageMimeType({ name: "photo.JFIF", mimeType: "" })).toBe("image/jpeg");
    expect(imageMimeType({ name: "photo.jfif", mimeType: "application/octet-stream" })).toBe(
      "image/jpeg",
    );
  });

  it("reads the legacy image/jpg label as JPEG", () => {
    expect(imageMimeType({ name: "photo", mimeType: "image/jpg" })).toBe("image/jpeg");
  });
});
