import type {
  CallQuality,
  ReceiveAudio,
  ReceivePreference,
  ReceiveVideo,
  SendAudio,
  SendFrameRate,
  SendQuality,
  SendResolution,
} from "../types";

/*
 * Call quality. Every pair of people in a Gather call has its own direct
 * connection, so the quality you send can be capped separately for each
 * person. What a person receives from you is the lower of:
 *   - what you choose to send to everyone, and
 *   - what that person asked to receive from you.
 */

export const sendResolutions: Record<
  SendResolution,
  { label: string; height: number; width: number }
> = {
  "360p": { label: "360p", height: 360, width: 640 },
  "480p": { label: "480p", height: 480, width: 854 },
  "720p": { label: "720p (HD)", height: 720, width: 1280 },
  "1080p": { label: "1080p (Full HD)", height: 1080, width: 1920 },
};

export const sendFrameRates: Record<SendFrameRate, string> = {
  15: "15 fps",
  30: "30 fps",
  60: "60 fps",
};

/** Opus bitrates for call audio. 32 kbps is the browser's usual voice rate. */
export const sendAudioLevels: Record<SendAudio, { label: string; bitrate: number }> = {
  low: { label: "Low (16 kbps)", bitrate: 16_000 },
  standard: { label: "Standard (32 kbps)", bitrate: 32_000 },
  high: { label: "High (64 kbps)", bitrate: 64_000 },
  best: { label: "Best (128 kbps)", bitrate: 128_000 },
};

/** Maximum video bitrate for each height and frame rate, in bits per second. */
const videoBitrates: Record<number, Record<SendFrameRate, number>> = {
  360: { 15: 300_000, 30: 500_000, 60: 800_000 },
  480: { 15: 500_000, 30: 800_000, 60: 1_200_000 },
  720: { 15: 1_000_000, 30: 1_800_000, 60: 2_800_000 },
  1080: { 15: 1_800_000, 30: 3_000_000, 60: 4_500_000 },
};

export const receiveVideoOptions: Record<
  ReceiveVideo,
  { label: string; height?: number; frameRate?: SendFrameRate }
> = {
  best: { label: "Best they send" },
  "720p": { label: "Up to 720p", height: 720 },
  "480p": { label: "Up to 480p", height: 480 },
  saver: { label: "Data saver (360p, 15 fps)", height: 360, frameRate: 15 },
  off: { label: "Off (audio only)" },
};

export const receiveAudioOptions: Record<
  ReceiveAudio,
  { label: string; bitrate?: number }
> = {
  standard: { label: "As they send" },
  saver: { label: "Data saver (16 kbps)", bitrate: 16_000 },
  off: { label: "Muted on this device" },
};

export const defaultSendQuality: SendQuality = {
  resolution: "720p",
  frameRate: 30,
  audio: "standard",
};
export const defaultReceivePreference: ReceivePreference = {
  video: "best",
  audio: "standard",
};
export const defaultCallQuality: CallQuality = {
  send: defaultSendQuality,
  receive: defaultReceivePreference,
};

const pick = <T extends string>(
  value: unknown,
  options: Record<T, unknown>,
  fallback: T,
): T =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(options, value)
    ? (value as T)
    : fallback;

export function normalizeSendQuality(value: unknown): SendQuality {
  const saved = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    resolution: pick(saved.resolution, sendResolutions, defaultSendQuality.resolution),
    frameRate:
      saved.frameRate === 15 || saved.frameRate === 30 || saved.frameRate === 60
        ? saved.frameRate
        : defaultSendQuality.frameRate,
    audio: pick(saved.audio, sendAudioLevels, defaultSendQuality.audio),
  };
}

/** Validates a preference from storage or from another participant. */
export function parseReceivePreference(value: unknown): ReceivePreference | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { video, audio } = value as Record<string, unknown>;
  if (
    typeof video !== "string" ||
    typeof audio !== "string" ||
    !Object.prototype.hasOwnProperty.call(receiveVideoOptions, video) ||
    !Object.prototype.hasOwnProperty.call(receiveAudioOptions, audio)
  )
    return undefined;
  return { video: video as ReceiveVideo, audio: audio as ReceiveAudio };
}

export function normalizeCallQuality(value: unknown): CallQuality {
  const saved = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    send: normalizeSendQuality(saved.send),
    receive: parseReceivePreference(saved.receive) ?? defaultReceivePreference,
  };
}

export const isDefaultPreference = (pref: ReceivePreference) =>
  pref.video === defaultReceivePreference.video &&
  pref.audio === defaultReceivePreference.audio;

/** The height and frame rate actually sent to one person. */
export function effectiveVideo(send: SendQuality, request?: ReceivePreference) {
  const cap = request ? receiveVideoOptions[request.video] : undefined;
  const height = Math.min(sendResolutions[send.resolution].height, cap?.height ?? Infinity);
  const frameRate = Math.min(send.frameRate, cap?.frameRate ?? Infinity) as SendFrameRate;
  return { height, frameRate, bitrate: videoBitrates[height][frameRate] };
}

/**
 * RTCRtpEncodingParameters for the video sent to one person. `trackHeight` is
 * the height of the camera or shared screen being sent; it is scaled down to
 * the target height, never up.
 */
export function videoEncoding(
  send: SendQuality,
  request: ReceivePreference | undefined,
  trackHeight: number | undefined,
) {
  if (request?.video === "off") return { active: false };
  const { height, frameRate, bitrate } = effectiveVideo(send, request);
  return {
    active: true,
    maxBitrate: bitrate,
    maxFramerate: frameRate,
    scaleResolutionDownBy:
      trackHeight && trackHeight > height ? trackHeight / height : 1,
  };
}

/** RTCRtpEncodingParameters for the audio sent to one person. */
export function audioEncoding(send: SendQuality, request?: ReceivePreference) {
  if (request?.audio === "off") return { active: false };
  const sendRate = sendAudioLevels[send.audio].bitrate;
  const cap = request ? receiveAudioOptions[request.audio].bitrate : undefined;
  return { active: true, maxBitrate: Math.min(sendRate, cap ?? Infinity) };
}

/** Camera capture size: never below 720p, so previews and recordings stay sharp. */
export function captureConstraints(send: SendQuality): MediaTrackConstraints {
  const size = send.resolution === "1080p" ? sendResolutions["1080p"] : sendResolutions["720p"];
  return {
    width: { ideal: size.width },
    height: { ideal: size.height },
    frameRate: { ideal: Math.max(30, send.frameRate) },
  };
}

/** Upper bound of data sent to one person per hour, in bytes. */
export function sendBytesPerHour(send: SendQuality) {
  return (
    ((effectiveVideo(send).bitrate + sendAudioLevels[send.audio].bitrate) * 3600) / 8
  );
}
