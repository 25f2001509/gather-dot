// Which file type to record. MP4 with H.264 video and AAC audio plays almost
// everywhere: phones, tablets, computers and Google Drive. iPads and iPhones
// (every browser there uses Safari's engine) can't show VP9 WebM video, and
// Apple's own players don't open WebM at all, so MP4 comes first.

const MP4 = "video/mp4;codecs=avc1,mp4a.40.2";
const VP9 = "video/webm;codecs=vp9,opus";
const VP8 = "video/webm;codecs=vp8,opus";

export interface FormatNeeds {
  /** A server reads the pieces as WebM (the YouTube relay, the cloud recorder). */
  webm?: boolean;
  /** For WebM, VP8 before VP9: VP9 is too slow for big or 60 fps video. */
  preferVp8?: boolean;
}

/** The first type, in order of preference, that this browser can record. */
export function recordingType(
  canRecord: (type: string) => boolean,
  needs: FormatNeeds = {},
): string | undefined {
  const webm = [...(needs.preferVp8 ? [VP8, VP9] : [VP9, VP8]), "video/webm"];
  // A bare "video/mp4" may carry codecs Apple devices can't play, so it
  // comes after WebM.
  const order = needs.webm ? webm : [MP4, ...webm, "video/mp4"];
  return order.find(canRecord);
}
