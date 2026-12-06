export type Page = "overview" | "meetings" | "recordings" | "settings";
export type RecordingDestination = "local" | "drive" | "both";
export type RecordingResolution = "480p" | "720p" | "1080p" | "1440p" | "2160p";
export type RecordingFrameRate = 30 | 60;
export type RecordingAudioQuality = "low" | "standard" | "high" | "best";
export interface RecordingQuality {
  resolution: RecordingResolution;
  frameRate: RecordingFrameRate;
  audio: RecordingAudioQuality;
}
/** What you send to everyone in a call. */
export type SendResolution = "360p" | "480p" | "720p" | "1080p";
export type SendFrameRate = 15 | 30 | 60;
export type SendAudio = "low" | "standard" | "high" | "best";
export interface SendQuality {
  resolution: SendResolution;
  frameRate: SendFrameRate;
  audio: SendAudio;
}
/** What you ask one person to send you, applied only on your connection. */
export type ReceiveVideo = "best" | "720p" | "480p" | "saver" | "off";
export type ReceiveAudio = "standard" | "saver" | "off";
export interface ReceivePreference {
  video: ReceiveVideo;
  audio: ReceiveAudio;
}
export interface CallQuality {
  send: SendQuality;
  receive: ReceivePreference;
}
export interface Meeting {
  id: string;
  title: string;
  date: string;
  duration: number;
  status: "scheduled" | "completed";
}
export interface Recording {
  id: string;
  meetingId: string;
  title: string;
  createdAt: string;
  duration: number;
  size: number;
  mimeType: string;
  status: "local" | "uploading" | "saved" | "error" | "recovering";
  destination?: RecordingDestination;
  /** Missing on recordings made before quality became selectable (720p, 24 fps). */
  quality?: RecordingQuality;
  localAvailable?: boolean;
  driveId?: string;
  driveUrl?: string;
  driveAccount?: string;
  error?: string;
}
export interface Settings {
  name: string;
  clientId: string;
  recordingDestination: RecordingDestination;
  recordingQuality: RecordingQuality;
  callQuality: CallQuality;
  /** Frosted glass panels; off gives solid panels. Saved per device. */
  glass: boolean;
}
export interface Participant {
  id: string;
  name: string;
  mic: boolean;
  camera: boolean;
  recording: boolean;
  sharing: boolean;
  recorder?: boolean;
  /** The host runs the meeting; the host can make anyone a co-host. */
  role?: "host" | "cohost";
  /** Streaming this meeting to YouTube from their browser. */
  streaming?: boolean;
}
export interface Message {
  id: string;
  name: string;
  text: string;
  time: number;
  /** The sender's role when they sent it, for a badge in chat. */
  role?: "host" | "cohost";
}
export interface RoomConfig {
  id: string;
  title: string;
  host: boolean;
  name: string;
  stream: MediaStream;
  cleanup: () => void;
  recorderToken?: string;
}
