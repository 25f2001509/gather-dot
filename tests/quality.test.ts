import { describe, expect, it } from "vitest";
import {
  audioBitrate,
  audioQualities,
  bytesPerHour,
  canvasSize,
  defaultQuality,
  isDemanding,
  normalizeQuality,
  qualityLabel,
  resolutions,
  videoBitrate,
} from "../src/lib/quality";
import { migrateSettings } from "../src/lib/storage";
import type { RecordingResolution } from "../src/types";

const order: RecordingResolution[] = ["480p", "720p", "1080p", "1440p", "2160p"];

describe("recording quality presets", () => {
  it("offers 480p through 4K as 16:9 sizes the encoder accepts", () => {
    expect(Object.keys(resolutions)).toEqual(order);
    expect(canvasSize({ ...defaultQuality, resolution: "2160p" })).toEqual({
      width: 3840,
      height: 2160,
    });
    for (const key of order) {
      const { width, height } = resolutions[key];
      expect(width % 2).toBe(0);
      expect(height % 2).toBe(0);
      expect(Math.abs(width / height - 16 / 9)).toBeLessThan(0.01);
    }
  });

  it("raises video bitrate with resolution and with 60 fps", () => {
    for (let i = 1; i < order.length; i++) {
      const lower = { ...defaultQuality, resolution: order[i - 1] };
      const higher = { ...defaultQuality, resolution: order[i] };
      expect(videoBitrate(higher)).toBeGreaterThan(videoBitrate(lower));
    }
    for (const resolution of order) {
      expect(
        videoBitrate({ ...defaultQuality, resolution, frameRate: 60 }),
      ).toBeGreaterThan(
        videoBitrate({ ...defaultQuality, resolution, frameRate: 30 }),
      );
    }
  });

  it("orders audio from low to best", () => {
    const rates = Object.keys(audioQualities).map((audio) =>
      audioBitrate({ ...defaultQuality, audio: audio as never }),
    );
    expect(rates).toEqual([...rates].sort((a, b) => a - b));
    expect(rates[0]).toBe(48_000);
    expect(rates.at(-1)).toBe(320_000);
  });

  it("estimates file size per hour from both bitrates", () => {
    // 720p at 30 fps (2.5 Mbps) plus standard audio (128 kbps).
    expect(bytesPerHour(defaultQuality)).toBe(((2_500_000 + 128_000) * 3600) / 8);
  });

  it("labels quality the way video sites do", () => {
    expect(qualityLabel(defaultQuality)).toBe("720p");
    expect(
      qualityLabel({ resolution: "1080p", frameRate: 60, audio: "best" }),
    ).toBe("1080p60");
  });

  it("flags settings that need a fast computer", () => {
    expect(isDemanding(defaultQuality)).toBe(false);
    expect(isDemanding({ ...defaultQuality, resolution: "480p", frameRate: 60 })).toBe(false);
    expect(isDemanding({ ...defaultQuality, frameRate: 60 })).toBe(true);
    expect(isDemanding({ ...defaultQuality, resolution: "2160p" })).toBe(true);
  });
});

describe("saved recording quality", () => {
  it("defaults to 720p, 30 fps, standard audio", () => {
    expect(migrateSettings({}).recordingQuality).toEqual({
      resolution: "720p",
      frameRate: 30,
      audio: "standard",
    });
  });

  it("keeps valid saved choices", () => {
    const quality = { resolution: "2160p", frameRate: 60, audio: "best" } as const;
    expect(migrateSettings({ recordingQuality: quality }).recordingQuality).toEqual(
      quality,
    );
  });

  it("replaces unknown or damaged values field by field", () => {
    expect(
      normalizeQuality({ resolution: "8k", frameRate: 120, audio: "best" }),
    ).toEqual({ resolution: "720p", frameRate: 30, audio: "best" });
    expect(normalizeQuality("1080p")).toEqual(defaultQuality);
    expect(normalizeQuality(null)).toEqual(defaultQuality);
  });
});
