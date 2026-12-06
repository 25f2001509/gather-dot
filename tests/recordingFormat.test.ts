import { describe, expect, it } from "vitest";
import { recordingType } from "../src/lib/recordingFormat";

const MP4 = "video/mp4;codecs=avc1,mp4a.40.2";
const VP9 = "video/webm;codecs=vp9,opus";
const VP8 = "video/webm;codecs=vp8,opus";
const browser = (...types: string[]) => (type: string) => types.includes(type);
const everything = browser(MP4, VP9, VP8, "video/webm", "video/mp4");

describe("recording file type", () => {
  it("records H.264/AAC MP4 when the browser can, so iPads and iPhones can play it", () => {
    expect(recordingType(everything)).toBe(MP4);
    expect(recordingType(everything, { preferVp8: true })).toBe(MP4);
  });

  it("falls back to WebM, VP9 first unless VP8 is preferred", () => {
    const webmOnly = browser(VP9, VP8, "video/webm");
    expect(recordingType(webmOnly)).toBe(VP9);
    expect(recordingType(webmOnly, { preferVp8: true })).toBe(VP8);
    expect(recordingType(browser("video/webm"))).toBe("video/webm");
  });

  it("uses any MP4 the browser offers only after WebM", () => {
    expect(recordingType(browser("video/mp4", VP8))).toBe(VP8);
    expect(recordingType(browser("video/mp4"))).toBe("video/mp4");
  });

  it("keeps WebM for servers that read WebM", () => {
    expect(recordingType(everything, { webm: true })).toBe(VP9);
    expect(recordingType(everything, { webm: true, preferVp8: true })).toBe(VP8);
    expect(recordingType(browser(MP4, "video/mp4"), { webm: true })).toBeUndefined();
  });

  it("finds nothing when the browser can't record", () => {
    expect(recordingType(() => false)).toBeUndefined();
  });
});
