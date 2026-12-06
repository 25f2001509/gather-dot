// Validation and encoder settings for the YouTube stream relay. Kept free of
// I/O so it can be unit tested.

/** YouTube's secure RTMP ingest; the stream key is appended as the path. */
export const YOUTUBE_RTMPS = 'rtmps://a.rtmps.youtube.com:443/live2';

/** Output sizes the app records at (16:9, 480p to 4K). */
const SIZES = new Set(['854x480', '1280x720', '1920x1080', '2560x1440', '3840x2160']);

/** YouTube stream keys are letters, digits and dashes (e.g. abcd-efgh-ijkl-mnop-qrst). */
export const validStreamKey = (key) => typeof key === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(key);
export const validMeetingId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id);

/** The RTMP(S) address for a stream key. The relay never sends anywhere else. */
export function streamTarget(key, base = YOUTUBE_RTMPS) {
  if (!validStreamKey(key)) throw new Error('Enter the stream key from YouTube Studio.');
  return `${base.replace(/\/$/, '')}/${key}`;
}

const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** Checks a start request from the browser and returns clean settings. */
export function parseStreamRequest(input) {
  const { meetingId, streamKey, width, height, frameRate, videoBitrate, audioBitrate } = input || {};
  if (!validMeetingId(meetingId)) throw new Error('Unknown meeting.');
  if (!validStreamKey(streamKey)) throw new Error('Enter the stream key from YouTube Studio.');
  if (!SIZES.has(`${width}x${height}`)) throw new Error('Unsupported stream resolution.');
  if (frameRate !== 30 && frameRate !== 60) throw new Error('Unsupported frame rate.');
  if (!inRange(videoBitrate, 300_000, 51_000_000)) throw new Error('Unsupported video bitrate.');
  if (!inRange(audioBitrate, 32_000, 320_000)) throw new Error('Unsupported audio bitrate.');
  return { meetingId, streamKey, width, height, frameRate, videoBitrate, audioBitrate };
}

/**
 * ffmpeg arguments: read the browser's WebM from stdin and send H.264/AAC in
 * FLV, which YouTube's RTMP ingest requires. Keyframes every two seconds, as
 * YouTube recommends, at the same size and frame rate as a recording.
 */
export function ffmpegArgs({ width, height, frameRate, videoBitrate, audioBitrate }, target) {
  const gop = String(frameRate * 2);
  return [
    '-hide_banner', '-loglevel', 'error',
    '-fflags', '+genpts', '-f', 'matroska', '-i', 'pipe:0',
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${frameRate}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-g', gop, '-keyint_min', gop, '-sc_threshold', '0',
    '-b:v', String(videoBitrate), '-maxrate', String(videoBitrate), '-bufsize', String(videoBitrate * 2),
    '-c:a', 'aac', '-b:a', String(audioBitrate), '-ar', '48000', '-ac', '2',
    '-f', 'flv', target,
  ];
}

/** Turns ffmpeg's last error lines into something a host can act on. */
export function explainFailure(stderr) {
  const text = String(stderr || '');
  if (/Connection refused|Input\/output error|Server returned 4\d\d|Broken pipe|Connection reset/i.test(text))
    return 'YouTube refused the stream. Check the stream key, and that live streaming is enabled in YouTube Studio.';
  if (/Invalid data found|EBML|Matroska/i.test(text)) return 'The relay could not read the video from your browser.';
  const last = text.trim().split('\n').pop();
  return last ? `The stream stopped: ${last.slice(0, 200)}` : 'The stream stopped unexpectedly.';
}
