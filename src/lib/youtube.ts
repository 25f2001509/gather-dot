import type { Participant, RecordingQuality } from "../types";
import { MeetingRecorder } from "./recorder";
import { audioBitrate, canvasSize, videoBitrate } from "./quality";

/*
 * Streaming a meeting to YouTube. The streaming person's browser composes the
 * meeting exactly as a recording (same layout, no chat or reactions) and sends
 * it, in one-second pieces, to a Gather stream relay, which converts it and
 * pushes it to YouTube. Browsers cannot send YouTube's RTMP themselves.
 */

const ENDPOINT_KEY = "gather-relay-endpoint";

export const savedRelayEndpoint = () => {
  try {
    return localStorage.getItem(ENDPOINT_KEY) || "";
  } catch {
    return "";
  }
};

/** Accepts HTTPS, or HTTP on this computer for local testing. */
export function cleanRelayEndpoint(value: string) {
  const url = new URL(value.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Enter the relay's HTTPS address. Localhost may use HTTP.");
  return url.href.replace(/\/$/, "");
}

export interface StreamStart {
  endpoint: string;
  relayKey: string;
  streamKey: string;
  meetingId: string;
  title: string;
  quality: RecordingQuality;
}

export class YouTubeStream {
  private recorder?: MeetingRecorder;
  private id?: string;
  private poll?: ReturnType<typeof setInterval>;
  private endpoint = "";
  private relayKey = "";
  private stopped = false;

  /** `onEnded` reports a stream that stopped by itself, with the reason. */
  constructor(private onEnded: (reason: string) => void) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(this.endpoint + path, {
      ...init,
      headers: { Authorization: `Bearer ${this.relayKey}`, ...init.headers },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(result.error || `The stream relay returned HTTP ${response.status}.`);
    return result as T;
  }

  async start(
    options: StreamStart,
    people: Participant[],
    streams: Map<string, MediaStream>,
    screens: Map<string, MediaStream>,
  ) {
    this.endpoint = cleanRelayEndpoint(options.endpoint);
    this.relayKey = options.relayKey.trim();
    const health = await this.call<{ protocol?: string }>("/health");
    if (health.protocol !== "gather-relay/1") throw new Error("This address is not a Gather stream relay.");
    try {
      localStorage.setItem(ENDPOINT_KEY, this.endpoint);
    } catch {
      // Remembering the address is a convenience only.
    }
    const { width, height } = canvasSize(options.quality);
    const created = await this.call<{ id: string }>("/streams", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        meetingId: options.meetingId,
        streamKey: options.streamKey.trim(),
        width,
        height,
        frameRate: options.quality.frameRate,
        videoBitrate: videoBitrate(options.quality),
        audioBitrate: audioBitrate(options.quality),
      }),
    });
    this.id = created.id;
    this.recorder = new MeetingRecorder(
      {
        id: crypto.randomUUID(),
        meetingId: options.meetingId,
        title: options.title,
        createdAt: new Date().toISOString(),
        duration: 0,
        size: 0,
        mimeType: "",
        status: "recovering",
        quality: options.quality,
      },
      (message) => this.end(message),
      {
        // Pieces arrive in order; the relay ignores a retried piece it already has.
        chunk: (blob, index) => this.send(blob, index),
        failure: "The stream relay stopped accepting video. The YouTube stream has ended.",
      },
      // The relay reads WebM and re-encodes it for YouTube, so use the
      // browser's lighter WebM encoder.
      { timeslice: 1000, preferVp8: true, webm: true },
    );
    this.recorder.update(people, streams, screens);
    try {
      await this.recorder.start();
    } catch (error) {
      await this.call(`/streams/${this.id}`, { method: "DELETE" }).catch(() => {});
      throw error;
    }
    // Notice if YouTube or the relay ends the stream.
    this.poll = setInterval(() => {
      void this.call<{ status: string; error?: string }>(`/streams/${this.id}`)
        .then((status) => {
          if (status.status !== "live") this.end(status.error || "The YouTube stream ended.");
        })
        .catch(() => {});
    }, 4000);
  }

  update(people: Participant[], streams: Map<string, MediaStream>, screens: Map<string, MediaStream>) {
    this.recorder?.update(people, streams, screens);
  }

  private async send(blob: Blob, index: number) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.call(`/streams/${this.id}/chunks?seq=${index}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: blob,
        });
        return;
      } catch (error) {
        if (attempt >= 2 || this.stopped) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }

  /** Stops by choice; the relay finishes sending what it has to YouTube. */
  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.poll);
    await this.recorder?.stop().catch(() => {});
    if (this.id) await this.call(`/streams/${this.id}`, { method: "DELETE" }).catch(() => {});
  }

  private end(reason: string) {
    if (this.stopped) return;
    void this.stop();
    this.onEnded(reason);
  }
}
