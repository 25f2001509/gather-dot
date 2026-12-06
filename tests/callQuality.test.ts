import { describe, expect, it } from "vitest";
import {
  audioEncoding,
  captureConstraints,
  defaultCallQuality,
  defaultSendQuality,
  effectiveVideo,
  isDefaultPreference,
  normalizeCallQuality,
  parseReceivePreference,
  sendBytesPerHour,
  videoEncoding,
} from "../src/lib/callQuality";
import { migrateSettings } from "../src/lib/storage";
import type { SendQuality } from "../src/types";

const hd60: SendQuality = { resolution: "1080p", frameRate: 60, audio: "best" };

describe("what each person receives", () => {
  it("sends your own quality when they ask for the best", () => {
    expect(effectiveVideo(hd60, { video: "best", audio: "standard" })).toEqual({
      height: 1080,
      frameRate: 60,
      bitrate: 4_500_000,
    });
  });

  it("never sends more than you chose, even if they ask for more", () => {
    const low: SendQuality = { resolution: "480p", frameRate: 15, audio: "low" };
    expect(effectiveVideo(low, { video: "720p", audio: "standard" }).height).toBe(480);
    expect(audioEncoding(low, { video: "best", audio: "standard" }).maxBitrate).toBe(16_000);
  });

  it("applies the lower of the two limits", () => {
    expect(effectiveVideo(hd60, { video: "720p", audio: "standard" })).toEqual({
      height: 720,
      frameRate: 60,
      bitrate: 2_800_000,
    });
    expect(effectiveVideo(hd60, { video: "saver", audio: "standard" })).toEqual({
      height: 360,
      frameRate: 15,
      bitrate: 300_000,
    });
    expect(audioEncoding(hd60, { video: "best", audio: "saver" }).maxBitrate).toBe(16_000);
  });

  it("stops sending video or audio that a person turned off", () => {
    expect(videoEncoding(hd60, { video: "off", audio: "standard" }, 1080)).toEqual({
      active: false,
    });
    expect(audioEncoding(hd60, { video: "best", audio: "off" })).toEqual({
      active: false,
    });
  });

  it("scales the camera or screen down to the target height, never up", () => {
    // A 1800px-tall shared screen sent at 720p.
    expect(
      videoEncoding(defaultSendQuality, undefined, 1800).scaleResolutionDownBy,
    ).toBe(2.5);
    // A 480px camera is not enlarged for a 720p target.
    expect(
      videoEncoding(defaultSendQuality, undefined, 480).scaleResolutionDownBy,
    ).toBe(1);
    expect(videoEncoding(defaultSendQuality, undefined, undefined)).toEqual({
      active: true,
      maxBitrate: 1_800_000,
      maxFramerate: 30,
      scaleResolutionDownBy: 1,
    });
  });
});

describe("camera capture and data estimates", () => {
  it("captures at least 720p, and 1080p or 60 fps when sending that", () => {
    expect(captureConstraints({ ...defaultSendQuality, resolution: "360p" })).toMatchObject({
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    });
    expect(captureConstraints(hd60)).toMatchObject({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 60 },
    });
  });

  it("estimates data sent to one person per hour", () => {
    expect(sendBytesPerHour(defaultSendQuality)).toBe(
      ((1_800_000 + 32_000) * 3600) / 8,
    );
  });
});

describe("saved and received preferences", () => {
  it("defaults to 720p, 30 fps, standard audio, receiving the best", () => {
    expect(migrateSettings({}).callQuality).toEqual(defaultCallQuality);
    expect(isDefaultPreference(defaultCallQuality.receive)).toBe(true);
  });

  it("keeps valid saved choices and repairs damaged ones", () => {
    expect(
      normalizeCallQuality({
        send: { resolution: "1080p", frameRate: 60, audio: "best" },
        receive: { video: "saver", audio: "off" },
      }),
    ).toEqual({ send: hd60, receive: { video: "saver", audio: "off" } });
    expect(
      normalizeCallQuality({
        send: { resolution: "8k", frameRate: 24, audio: "loud" },
        receive: { video: "huge" },
      }),
    ).toEqual(defaultCallQuality);
  });

  it("rejects preferences from other people that aren't known values", () => {
    expect(parseReceivePreference({ video: "480p", audio: "saver" })).toEqual({
      video: "480p",
      audio: "saver",
    });
    expect(parseReceivePreference({ video: "4k", audio: "saver" })).toBeUndefined();
    expect(parseReceivePreference({ video: "toString", audio: "off" })).toBeUndefined();
    expect(parseReceivePreference("off")).toBeUndefined();
  });
});
