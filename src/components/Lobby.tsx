import { useEffect, useRef, useState } from "react";
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  ShieldCheck,
  LoaderCircle,
  Users,
} from "lucide-react";
import type { RoomConfig, Settings } from "../types";
import { Modal, VideoElement } from "./ui";
import { prepareStream } from "../lib/media";
export function Lobby({
  id,
  host,
  title,
  settings,
  onClose,
  onJoin,
}: {
  id: string;
  host: boolean;
  title: string;
  settings: Settings;
  onClose: () => void;
  onJoin: (room: RoomConfig) => void;
}) {
  const [name, setName] = useState(settings.name),
    [meetingTitle, setTitle] = useState(title),
    [stream, setStream] = useState<MediaStream>(),
    [mic, setMic] = useState(false),
    [camera, setCamera] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const streamRef = useRef<MediaStream | undefined>(undefined),
    transferred = useRef(false),
    alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      if (!transferred.current)
        streamRef.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  async function enable() {
    setBusy(true);
    setError("");
    try {
      let media: MediaStream;
      try {
        media = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch {
        media = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        setError(
          "Camera unavailable. You can still join with your microphone.",
        );
      }
      if (!alive.current) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = media;
      setStream(media);
      setMic(!!media.getAudioTracks().length);
      setCamera(!!media.getVideoTracks().length);
    } catch {
      setError(
        "Camera or microphone access is unavailable. Check browser permissions, or join with both off.",
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function join() {
    setBusy(true);
    setError("");
    try {
      const prepared = await prepareStream(stream);
      transferred.current = true;
      onJoin({
        id,
        host,
        title: meetingTitle.trim() || "Untitled meeting",
        name: name.trim(),
        ...prepared,
      });
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not open the meeting.",
      );
      setBusy(false);
    }
  }
  return (
    <Modal
      title={host ? "New meeting" : "Join meeting"}
      onClose={onClose}
      wide
    >
      <div className="lobby-layout">
        <div>
          <div className="lobby-preview">
            {camera && stream ? (
              <VideoElement stream={stream} muted />
            ) : (
              <div className="preview-off">
                <VideoOff size={34} />
                <span>Your camera is off</span>
              </div>
            )}
            <span className="preview-label">{name || "You"}</span>
            <div className="preview-controls">
              <button
                aria-label={mic ? "Mute microphone" : "Enable microphone"}
                className={`round-control ${!mic ? "is-off" : ""}`}
                onClick={() => {
                  if (!stream?.getAudioTracks().length) {
                    void enable();
                    return;
                  }
                  stream.getAudioTracks().forEach((t) => (t.enabled = !mic));
                  setMic(!mic);
                }}
              >
                {mic ? <Mic size={19} /> : <MicOff size={19} />}
              </button>
              <button
                aria-label={camera ? "Turn camera off" : "Enable camera"}
                className={`round-control ${!camera ? "is-off" : ""}`}
                onClick={() => {
                  if (!stream?.getVideoTracks().length) {
                    void enable();
                    return;
                  }
                  stream.getVideoTracks().forEach((t) => (t.enabled = !camera));
                  setCamera(!camera);
                }}
              >
                {camera ? <Video size={19} /> : <VideoOff size={19} />}
              </button>
            </div>
          </div>
          <button
            className="button secondary full-width"
            onClick={() => void enable()}
            disabled={busy}
          >
            {busy ? (
              <LoaderCircle className="spin" size={18} />
            ) : (
              <Video size={18} />
            )}
            Enable camera & microphone
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <h3>
            {host
              ? "Check your camera, then open the room."
              : "Check your camera, then join."}
          </h3>
          <label>
            Your name
            <input
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={48}
              placeholder="Shown to everyone in the meeting"
              required
            />
          </label>
          {host && (
            <label>
              Meeting name
              <input
                value={meetingTitle}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                required
                placeholder="A great conversation"
              />
            </label>
          )}
          <p className="fine-print">
            <Users size={16} /> Up to 6 people. Invite them with a link.
          </p>
          <p className="consent-note">
            <ShieldCheck size={19} />
            Participants can record this meeting. A visible banner appears
            whenever someone records.
          </p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="button primary full-width"
            disabled={busy || !name.trim()}
            type="submit"
          >
            {busy ? (
              <LoaderCircle className="spin" size={18} />
            ) : (
              <Video size={18} />
            )}{" "}
            {host ? "Start meeting" : "Join meeting"}
          </button>
        </form>
      </div>
    </Modal>
  );
}
