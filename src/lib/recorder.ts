import type { Participant, Recording, RecordingQuality } from "../types";
import { clearChunks, initials, saveChunk, saveRecording } from "./storage";
import {
  audioBitrate,
  canvasSize,
  defaultQuality,
  isDemanding,
  videoBitrate,
} from "./quality";

import { recordingType } from "./recordingFormat";
import { containIn, gridLayout, presenterLayout, type Rect } from "./recordingLayout";

/** The layout is drawn on this grid, then scaled to the chosen resolution. */
const LAYOUT_HEIGHT = 720;
/** Microphone level (RMS, 0–1) that counts as speaking, about −34 dBFS. */
export const SPEAKING_LEVEL = 0.02;
/** How long a speaker's tile stays after they stop, so tiles don't flicker. */
export const SPEAKING_HOLD_MS = 2500;

export interface RecordingSink {
  chunk: (blob: Blob, index: number) => Promise<void>;
  /** Shown if a chunk can't be delivered. */
  failure?: string;
}

export interface RecorderOptions {
  /** How often the encoder hands over media, in ms (live streams use less). */
  timeslice?: number;
  /** Prefer the cheaper VP8 encoder, e.g. when a server re-encodes anyway. */
  preferVp8?: boolean;
  /** Record WebM, for a server that reads the pieces as WebM. */
  webm?: boolean;
}

interface Source {
  video: HTMLVideoElement;
  source?: MediaStreamAudioSourceNode;
  /** Measures a microphone's level to tell who is speaking. */
  analyser?: AnalyserNode;
  stream: MediaStream;
}

const isReady = (video?: HTMLVideoElement) =>
  !!video && video.readyState >= 2 && video.videoWidth > 0;

export class MeetingRecorder {
  private canvas = document.createElement("canvas");
  private context = this.canvas.getContext("2d")!;
  private audio = new AudioContext();
  private destination = this.audio.createMediaStreamDestination();
  /** Each person's camera and microphone. */
  private videos = new Map<string, Source>();
  /** Shared screens, with any shared tab audio, which is mixed in too. */
  private screens = new Map<string, Source>();
  private lastStreams = new Map<string, MediaStream>();
  private lastScreens = new Map<string, MediaStream>();
  private lastSpoke = new Map<string, number>();
  // About 43 ms per reading (at 48 kHz), so short words count as speech.
  private levels = new Float32Array(2048);
  private recorder?: MediaRecorder;
  private timer?: ReturnType<typeof setInterval>;
  private parts: Blob[] = [];
  private pending: Promise<void> = Promise.resolve();
  private writeError?: Error;
  private startTime = 0;
  private chunkCount = 0;
  private totalBytes = 0;
  private people: Participant[] = [];
  private output?: MediaStream;
  private stopped?: Promise<{ record: Recording; blob: Blob }>;
  private quality: RecordingQuality;
  private scale: number;
  private layoutWidth: number;
  constructor(
    private record: Recording,
    private onError: (message: string) => void,
    private sink?: RecordingSink,
    private options: RecorderOptions = {},
  ) {
    this.quality = record.quality ?? defaultQuality;
    const { width, height } = canvasSize(this.quality);
    this.canvas.width = width;
    this.canvas.height = height;
    this.scale = height / LAYOUT_HEIGHT;
    this.layoutWidth = width / this.scale;
  }
  update(
    people: Participant[],
    streams: Map<string, MediaStream>,
    screens: Map<string, MediaStream> = new Map(),
  ) {
    people = people.filter((p) => !p.recorder);
    this.people = people;
    this.lastStreams = streams;
    this.lastScreens = screens;
    const present = new Map(people.map((p) => [p.id, p]));
    this.sync(
      this.videos,
      new Map([...streams].filter(([id]) => present.has(id))),
      true,
    );
    this.sync(
      this.screens,
      new Map([...screens].filter(([id]) => present.get(id)?.sharing)),
      false,
    );
  }
  /** Rebuilds one person's sources after their microphone track changed. */
  refreshSource(id: string, stream: MediaStream) {
    const entry = this.videos.get(id);
    if (entry) this.release(entry);
    this.videos.delete(id);
    const streams = new Map(this.lastStreams);
    streams.set(id, stream);
    this.update(this.people, streams, this.lastScreens);
  }
  /** Keeps one hidden video (and audio source) per wanted stream. */
  private sync(
    entries: Map<string, Source>,
    wanted: Map<string, MediaStream>,
    listen: boolean,
  ) {
    for (const [id, entry] of entries)
      if (wanted.get(id) !== entry.stream) {
        this.release(entry);
        entries.delete(id);
      }
    for (const [id, stream] of wanted) {
      if (entries.has(id)) continue;
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      void video.play().catch(() => {});
      let source: MediaStreamAudioSourceNode | undefined,
        analyser: AnalyserNode | undefined;
      if (stream.getAudioTracks().length) {
        source = this.audio.createMediaStreamSource(stream);
        if (listen) {
          // The analyser passes audio through unchanged on its way to the mix.
          analyser = this.audio.createAnalyser();
          analyser.fftSize = this.levels.length;
          source.connect(analyser);
          analyser.connect(this.destination);
        } else source.connect(this.destination);
      }
      entries.set(id, { video, source, analyser, stream });
    }
  }
  private release(entry: Source) {
    entry.source?.disconnect();
    entry.analyser?.disconnect();
    entry.video.srcObject = null;
  }
  /** Notes who is speaking now, from each microphone's level. */
  private listen(now: number) {
    for (const [id, entry] of this.videos) {
      if (!entry.analyser) continue;
      entry.analyser.getFloatTimeDomainData(this.levels);
      let sum = 0;
      for (const sample of this.levels) sum += sample * sample;
      if (Math.sqrt(sum / this.levels.length) > SPEAKING_LEVEL)
        this.lastSpoke.set(id, now);
    }
  }
  async start() {
    if (typeof MediaRecorder === "undefined" || !this.canvas.captureStream)
      throw new Error(
        "Recording is not supported in this browser. Try Chrome or Edge.",
      );
    await this.audio.resume();
    // MP4 (H.264) when possible, so the file plays on iPads and iPhones too.
    // For WebM, VP9 makes smaller files, but browsers encode it in software and
    // it falls behind at high resolutions and 60 fps (about 24 fps at 4K in
    // testing, where VP8 held 30), so demanding settings prefer VP8.
    const mimeType = recordingType((type) => MediaRecorder.isTypeSupported(type), {
      webm: this.options.webm,
      preferVp8: this.options.preferVp8 || isDemanding(this.quality),
    });
    if (!mimeType)
      throw new Error("This browser does not support meeting recording.");
    this.record.mimeType = mimeType;
    this.record.status = "recovering";
    if (!this.sink) await saveRecording(this.record);
    this.draw();
    this.output = this.canvas.captureStream(this.quality.frameRate);
    this.destination.stream
      .getAudioTracks()
      .forEach((track) => this.output!.addTrack(track));
    this.recorder = new MediaRecorder(this.output, {
      mimeType,
      videoBitsPerSecond: videoBitrate(this.quality),
      audioBitsPerSecond: audioBitrate(this.quality),
    });
    this.recorder.ondataavailable = (event) => {
      if (!event.data.size) return;
      const index = this.chunkCount++;
      this.totalBytes += event.data.size;
      if (!this.sink) this.parts.push(event.data);
      this.pending = this.pending
        .then(async () => {
          if (this.sink) { await this.sink.chunk(event.data, index); return; }
          await saveChunk(this.record.id, index, event.data);
          await saveRecording({
            ...this.record,
            duration: Math.round((Date.now() - this.startTime) / 1000),
          });
        })
        .catch((error) => {
          this.writeError = error;
          this.onError(
            this.sink
              ? this.sink.failure ?? "Cloud recorder could not store media."
              : "Device storage is full. Stop recording and download a copy before leaving.",
          );
        });
    };
    this.recorder.onerror = () =>
      this.onError(
        "The browser interrupted recording. Stop recording to recover the available video.",
      );
    this.startTime = Date.now();
    this.recorder.start(this.options.timeslice ?? 2000);
    this.timer = setInterval(() => this.draw(), 1000 / this.quality.frameRate);
  }
  private draw() {
    const ctx = this.context;
    // Draw in 720-line layout units; the transform maps them onto the real
    // canvas, so video frames are sampled at the full output resolution.
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.imageSmoothingQuality = "high";
    const w = this.layoutWidth,
      h = LAYOUT_HEIGHT;
    ctx.fillStyle = "#151422";
    ctx.fillRect(0, 0, w, h);
    const now = performance.now();
    this.listen(now);
    const people = this.people.slice(0, 6);
    const presenter = people.find(
      (p) => p.sharing && isReady(this.screens.get(p.id)?.video),
    );
    if (presenter) {
      // Like a call's presentation view: the screen large and uncovered, with
      // small tiles beside it for the presenter and anyone whose mic is on
      // and who is speaking now.
      const speaking = people.filter(
        (p) =>
          p.id !== presenter.id &&
          p.mic &&
          now - (this.lastSpoke.get(p.id) ?? -Infinity) < SPEAKING_HOLD_MS,
      );
      const shown = [presenter, ...speaking];
      const { screen, tiles } = presenterLayout(w, h, shown.length);
      this.drawScreen(this.screens.get(presenter.id)!.video, screen);
      shown.forEach((person, i) =>
        this.drawTile(person, people.indexOf(person), tiles[i], person === presenter),
      );
    } else {
      gridLayout(w, h, people.length).forEach((rect, i) =>
        this.drawTile(people[i], i, rect, false),
      );
    }
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.fillStyle = "#c7bedc";
    ctx.font = "500 17px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("gather  /  " + this.record.title, 20, h - 18);
    ctx.textAlign = "right";
    ctx.fillText(new Date().toLocaleTimeString(), w - 20, h - 18);
  }
  private drawScreen(video: HTMLVideoElement, box: Rect) {
    const ctx = this.context;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, 14);
    ctx.clip();
    ctx.fillStyle = "#0d0c14";
    ctx.fillRect(box.x, box.y, box.w, box.h);
    const fit = containIn(box, video.videoWidth, video.videoHeight);
    ctx.drawImage(video, fit.x, fit.y, fit.w, fit.h);
    ctx.restore();
  }
  /** One person's camera (or initials) with their name along the bottom. */
  private drawTile(person: Participant, index: number, box: Rect, presenting: boolean) {
    const ctx = this.context;
    const { x, y, w, h } = box;
    const small = h < 220;
    const video = this.videos.get(person.id)?.video;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, small ? 12 : 16);
    ctx.clip();
    ctx.fillStyle = ["#34334d", "#3b4945", "#494053", "#394653", "#51483d", "#403b53"][index % 6];
    ctx.fillRect(x, y, w, h);
    if (person.camera && isReady(video)) {
      const scale = Math.max(w / video!.videoWidth, h / video!.videoHeight);
      const vw = video!.videoWidth * scale,
        vh = video!.videoHeight * scale;
      ctx.drawImage(video!, x + (w - vw) / 2, y + (h - vh) / 2, vw, vh);
    } else {
      ctx.fillStyle = "#e4dafa";
      ctx.font = `600 ${small ? 34 : 54}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(initials(person.name), x + w / 2, y + h / 2 + (small ? 6 : 18));
    }
    const bar = small ? 30 : 44;
    ctx.fillStyle = "#13131bcc";
    ctx.fillRect(x, y + h - bar, w, bar);
    ctx.fillStyle = "white";
    ctx.font = `500 ${small ? 14 : 18}px sans-serif`;
    ctx.textAlign = "left";
    const note = presenting ? " · presenting" : person.mic ? "" : " · muted";
    ctx.fillText(`${person.name}${note}`, x + (small ? 10 : 16), y + h - (small ? 10 : 16), w - 20);
    ctx.restore();
  }
  stop() {
    return (this.stopped ||= new Promise<{ record: Recording; blob: Blob }>(
      (resolve, reject) => {
        if (!this.recorder) {
          this.dispose();
          reject(new Error("Recording has not started."));
          return;
        }
        const finish = async () => {
          clearInterval(this.timer);
          await this.pending;
          const blob = new Blob(this.parts, { type: this.recorder!.mimeType });
          const record = {
            ...this.record,
            duration: Math.round((Date.now() - this.startTime) / 1000),
            size: this.totalBytes,
            status: "local" as const,
            localAvailable: true,
          };
          try {
            if (!this.sink) {
              await saveRecording(record, blob);
              await clearChunks(record.id);
            }
          } catch (error) {
            record.error =
              "Could not save locally. Download this recording now.";
            this.writeError = error as Error;
          }
          this.dispose();
          if (this.writeError)
            this.onError(
              "Local storage could not save the full recording. Download the recovery copy now.",
            );
          resolve({ record, blob });
        };
        this.recorder.onstop = () => void finish();
        if (this.recorder.state === "inactive") void finish();
        else this.recorder.stop();
      },
    ));
  }
  dispose() {
    clearInterval(this.timer);
    this.output?.getTracks().forEach((t) => t.stop());
    this.videos.forEach((entry) => this.release(entry));
    this.videos.clear();
    this.screens.forEach((entry) => this.release(entry));
    this.screens.clear();
    void this.audio.close().catch(() => {});
  }
}
