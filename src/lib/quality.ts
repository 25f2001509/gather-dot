import type {
  RecordingAudioQuality,
  RecordingFrameRate,
  RecordingQuality,
  RecordingResolution,
} from "../types";

/**
 * Recording quality presets. The recorder lays out the meeting on a 1280×720
 * grid and scales it to the chosen resolution, so every preset is 16:9.
 * Video bitrates are targets for the browser's encoder, sized for meeting
 * content (mostly faces and shared screens), and rise with frame rate.
 */
export const resolutions: Record<
  RecordingResolution,
  {
    label: string;
    width: number;
    height: number;
    bitrate: Record<RecordingFrameRate, number>;
  }
> = {
  "480p": {
    label: "480p (SD)",
    width: 854,
    height: 480,
    bitrate: { 30: 1_200_000, 60: 1_800_000 },
  },
  "720p": {
    label: "720p (HD)",
    width: 1280,
    height: 720,
    bitrate: { 30: 2_500_000, 60: 4_000_000 },
  },
  "1080p": {
    label: "1080p (Full HD)",
    width: 1920,
    height: 1080,
    bitrate: { 30: 5_000_000, 60: 8_000_000 },
  },
  "1440p": {
    label: "1440p (2K)",
    width: 2560,
    height: 1440,
    bitrate: { 30: 10_000_000, 60: 15_000_000 },
  },
  "2160p": {
    label: "2160p (4K)",
    width: 3840,
    height: 2160,
    bitrate: { 30: 20_000_000, 60: 30_000_000 },
  },
};

export const frameRates: Record<RecordingFrameRate, string> = {
  30: "30 fps",
  60: "60 fps",
};

/** Opus bitrates. 320 kbps is near the codec's ceiling for transparent audio. */
export const audioQualities: Record<
  RecordingAudioQuality,
  { label: string; bitrate: number }
> = {
  low: { label: "Low (48 kbps)", bitrate: 48_000 },
  standard: { label: "Standard (128 kbps)", bitrate: 128_000 },
  high: { label: "High (192 kbps)", bitrate: 192_000 },
  best: { label: "Best (320 kbps)", bitrate: 320_000 },
};

export const defaultQuality: RecordingQuality = {
  resolution: "720p",
  frameRate: 30,
  audio: "standard",
};

/** Accepts anything read from storage and returns a valid quality. */
export function normalizeQuality(value: unknown): RecordingQuality {
  const saved = (value && typeof value === "object" ? value : {}) as Partial<
    Record<keyof RecordingQuality, unknown>
  >;
  return {
    resolution:
      typeof saved.resolution === "string" && saved.resolution in resolutions
        ? (saved.resolution as RecordingResolution)
        : defaultQuality.resolution,
    frameRate:
      saved.frameRate === 30 || saved.frameRate === 60
        ? saved.frameRate
        : defaultQuality.frameRate,
    audio:
      typeof saved.audio === "string" && saved.audio in audioQualities
        ? (saved.audio as RecordingAudioQuality)
        : defaultQuality.audio,
  };
}

export function videoBitrate(quality: RecordingQuality) {
  return resolutions[quality.resolution].bitrate[quality.frameRate];
}

export function audioBitrate(quality: RecordingQuality) {
  return audioQualities[quality.audio].bitrate;
}

export function canvasSize(quality: RecordingQuality) {
  const { width, height } = resolutions[quality.resolution];
  return { width, height };
}

/** Approximate file size of one hour at this quality, in bytes. */
export function bytesPerHour(quality: RecordingQuality) {
  return ((videoBitrate(quality) + audioBitrate(quality)) * 3600) / 8;
}

/** Short label such as "720p" or "1080p60", the way video sites name quality. */
export function qualityLabel(quality: RecordingQuality) {
  return `${quality.resolution}${quality.frameRate === 60 ? "60" : ""}`;
}

/** Settings that ask a lot of the computer's video encoder. */
export function isDemanding(quality: RecordingQuality) {
  return (
    quality.resolution === "1440p" ||
    quality.resolution === "2160p" ||
    (quality.frameRate === 60 && quality.resolution !== "480p")
  );
}
