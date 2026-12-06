import { useEffect, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  MessageSquare,
  Users,
  PhoneOff,
  Copy,
  Check,
  Send,
  LoaderCircle,
  Circle,
  Square,
  X,
  Volume2,
  ShieldCheck,
  SlidersHorizontal,
  PanelRight,
  Maximize2,
  LayoutGrid,
  Smile,
  Shield,
  Trash2,
  Radio,
} from "lucide-react";
import type {
  CallQuality,
  Message,
  Participant,
  ReceivePreference,
  Recording,
  RecordingDestination,
  RecordingQuality,
  RoomConfig,
  SendQuality,
} from "../types";
import {
  MeetingRoom,
  type ConnectionStats,
  type IncomingStats,
  type Reaction,
} from "../lib/room";
import {
  canSendChat,
  chatModes,
  defaultControls,
  isModerator,
  reactionNames,
  reactionPalette,
  type ChatMode,
  type MeetingControls,
} from "../lib/meetingControls";
import { YouTubeStream, savedRelayEndpoint } from "../lib/youtube";
import { captureConstraints, isDefaultPreference } from "../lib/callQuality";
import {
  ReceivePreferencePicker,
  SendQualityPicker,
} from "./CallQualityControls";
import {
  MeetingRecorder,
  SPEAKING_HOLD_MS,
  SPEAKING_LEVEL,
} from "../lib/recorder";
import {
  formatDuration,
  initials,
  meetingLink,
  readLocal,
  writeLocal,
} from "../lib/storage";
import { isPlaceholder } from "../lib/media";
import { DriveIcon, Logo, Modal, VideoElement } from "./ui";
import { RecordingDestinationPicker } from "./RecordingDestinationPicker";
import { RecordingQualityPicker } from "./RecordingQualityPicker";
import { cloud, cloudTerminal, type CloudSession } from "../lib/cloud";
import { drive } from "../lib/drive";

type CallLayout = "sidebar" | "spotlight" | "tiles";
type Panel = "chat" | "people" | "quality" | "host";
/** A reaction floating up over the call for a few seconds. */
interface FloatingReaction {
  id: string;
  emoji: string;
  name: string;
  left: number;
}
const viewOptions: { key: CallLayout; label: string; Icon: typeof LayoutGrid }[] = [
  { key: "sidebar", label: "Sidebar", Icon: PanelRight },
  { key: "spotlight", label: "Full screen", Icon: Maximize2 },
  { key: "tiles", label: "Tiles", Icon: LayoutGrid },
];

const formatRate = (kbps?: number) =>
  kbps === undefined
    ? "measuring…"
    : kbps >= 1000
      ? `${(kbps / 1000).toFixed(1)} Mbps`
      : `${Math.round(kbps)} kbps`;

/** One line saying what a person is actually sending me right now. */
function describeIncoming(
  stats: IncomingStats | undefined,
  preference: ReceivePreference,
  measured: boolean,
) {
  if (!measured) return "Measuring…";
  const video =
    preference.video === "off"
      ? "Video off"
      : stats?.height && stats.videoKbps !== undefined
        ? `${stats.height}p, ${Math.round(stats.frameRate ?? 0)} fps, ${formatRate(stats.videoKbps)}`
        : "No video yet";
  const audio =
    preference.audio === "off"
      ? "audio muted"
      : `audio ${formatRate(stats?.audioKbps)}`;
  return `Receiving: ${video}; ${audio}`;
}

export function Call({
  config,
  onLeave,
  onRecording,
  driveConnected,
  defaultDestination,
  defaultQuality,
  defaultCallQuality,
  onConnectDrive,
  canConnectDrive,
  connectingDrive,
}: {
  config: RoomConfig;
  onLeave: () => void;
  onRecording: (record: Recording, blob: Blob) => Promise<void>;
  driveConnected: boolean;
  defaultDestination: RecordingDestination;
  defaultQuality: RecordingQuality;
  defaultCallQuality: CallQuality;
  onConnectDrive: () => Promise<void>;
  canConnectDrive: boolean;
  connectingDrive: boolean;
}) {
  const [people, setPeople] = useState<Participant[]>([]),
    [streams, setStreams] = useState(new Map<string, MediaStream>()),
    [screens, setScreens] = useState(new Map<string, MediaStream>()),
    [messages, setMessages] = useState<Message[]>([]),
    [message, setMessage] = useState(""),
    [panel, setPanel] = useState<Panel | null>(null),
    [status, setStatus] = useState("Opening your meeting…"),
    [error, setError] = useState(""),
    [elapsed, setElapsed] = useState(0),
    [copied, setCopied] = useState(false),
    [recording, setRecording] = useState(false),
    [saving, setSaving] = useState(false),
    [recordPrompt, setRecordPrompt] = useState(false),
    [leavePrompt, setLeavePrompt] = useState(false),
    [blocked, setBlocked] = useState(false),
    [unread, setUnread] = useState(0),
    [destination, setDestination] =
      useState<RecordingDestination>(defaultDestination),
    [quality, setQuality] = useState<RecordingQuality>(defaultQuality),
    [sendQuality, setSendQuality] = useState<SendQuality>(defaultCallQuality.send),
    // What I receive from each person; anyone not listed gets the default.
    [receivePrefs, setReceivePrefs] = useState<Record<string, ReceivePreference>>({}),
    [connectionStats, setConnectionStats] = useState<ConnectionStats | null>(null),
    // How I see a presentation; remembered on this device.
    [layout, setLayout] = useState<CallLayout>(() => {
      const saved = readLocal<string>("callLayout", "sidebar");
      return saved === "spotlight" || saved === "tiles" ? saved : "sidebar";
    }),
    [speaking, setSpeaking] = useState<Set<string>>(new Set()),
    // Allowed reactions and chat rules, set by the host and co-hosts.
    [controls, setControls] = useState<MeetingControls>(defaultControls),
    [floating, setFloating] = useState<FloatingReaction[]>([]),
    [reactionsOpen, setReactionsOpen] = useState(false),
    // Going live on YouTube. Keys stay in this tab's memory only.
    [liveDialog, setLiveDialog] = useState(false),
    [liveEndpoint, setLiveEndpoint] = useState(savedRelayEndpoint),
    [relayKey, setRelayKey] = useState(""),
    [streamKey, setStreamKey] = useState(""),
    [liveQuality, setLiveQuality] = useState<RecordingQuality>(defaultQuality),
    [liveBusy, setLiveBusy] = useState(false),
    [liveError, setLiveError] = useState("");
  const [useCloud, setUseCloud] = useState(cloud.preferred);
  const [cloudSession, setCloudSession] = useState<CloudSession | null>(null);
  const cloudRef = useRef<CloudSession | null>(null);
  const cloudStartId = useRef<string | null>(null);
  const cloudGrant = useRef(crypto.randomUUID());
  const cloudMode = useCloud && destination !== "local";
  useEffect(() => {
    if (!cloudSession || cloudTerminal(cloudSession.status)) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void cloud.session(cloudSession.id).then(next => {
        if (cancelled || cloudRef.current?.id !== next.id) return;
        cloudRef.current = next; setCloudSession(next);
        if (cloudTerminal(next.status)) {
          cloudStartId.current = null;
          if (next.status === "failed") setError("Cloud recording stopped: no usable provider remains. Check the recording timeline in your cloud library.");
          if (!recorder.current) {
            recordingRef.current = false; setRecording(false);
            room.current?.updateState({ recording: false });
          }
        }
      }).catch(() => { if (!cancelled) setError("Cloud status is unreachable. The server controls failover independently; reconnect to check recording status."); });
    }, 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [cloudSession?.id, cloudSession?.status]);
  const room = useRef<MeetingRoom | undefined>(undefined),
    recorder = useRef<MeetingRecorder | undefined>(undefined),
    screen = useRef<MediaStream | undefined>(undefined),
    cameraTrack = useRef(config.stream.getVideoTracks()[0]),
    peopleRef = useRef<Participant[]>([]),
    closing = useRef(false),
    recordingRef = useRef(false),
    savePromise = useRef<Promise<void> | undefined>(undefined),
    chatEnd = useRef<HTMLDivElement>(null),
    panelRef = useRef(panel),
    streamer = useRef<YouTubeStream | undefined>(undefined);
  const self = people.find((p) => p.id === room.current?.id),
    recorders = people.filter((p) => p.recording),
    moderator = isModerator(self),
    isHost = self?.role === "host",
    liveBy = people.find((p) => p.streaming),
    chatAllowed = canSendChat(controls, self);
  panelRef.current = panel;
  useEffect(() => {
    const instance = new MeetingRoom(config, {
      participants: (participants) => {
        peopleRef.current = participants;
        setPeople(participants);
        setStreams(new Map(instance.streams));
        setScreens(new Map(instance.screens));
        recorder.current?.update(participants, instance.streams, instance.screens);
        streamer.current?.update(participants, instance.streams, instance.screens);
      },
      stream: () => {
        setStreams(new Map(instance.streams));
        recorder.current?.update(peopleRef.current, instance.streams, instance.screens);
        streamer.current?.update(peopleRef.current, instance.streams, instance.screens);
      },
      screen: () => {
        setScreens(new Map(instance.screens));
        recorder.current?.update(peopleRef.current, instance.streams, instance.screens);
        streamer.current?.update(peopleRef.current, instance.streams, instance.screens);
      },
      message: (msg) => {
        setMessages((previous) => [...previous.slice(-499), msg]);
        if (panelRef.current !== "chat") setUnread((n) => n + 1);
      },
      controls: setControls,
      reaction: (reaction) => showReaction(reaction),
      messageDeleted: (id) =>
        setMessages((previous) => previous.filter((m) => m.id !== id)),
      chatCleared: () => setMessages([]),
      status: setStatus,
      error: setError,
      ended: () => {
        setError("The host has left. This meeting has ended.");
        void finishRecording();
      },
    });
    room.current = instance;
    void instance.setSendQuality(defaultCallQuality.send);
    void instance.start().catch((error) => setError(error.message));
    const start = Date.now();
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      clearInterval(timer);
      window.removeEventListener("beforeunload", warn);
      void streamer.current?.stop();
      instance.stop();
      screen.current?.getTracks().forEach((t) => t.stop());
      cameraTrack.current?.stop();
      config.cleanup();
    };
  }, []);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, panel]);
  // Capture the camera at the size being sent (never below 720p, so the
  // preview and recordings stay sharp), then re-apply each connection's limits.
  useEffect(() => {
    const track = cameraTrack.current;
    void (async () => {
      if (track && !isPlaceholder(track) && track.readyState === "live")
        await track.applyConstraints(captureConstraints(sendQuality)).catch(() => {});
      await room.current?.setSendQuality(sendQuality);
    })();
  }, [sendQuality]);
  const others = people.filter(
    (p) => p.id !== room.current?.id && !p.recorder,
  );
  const receiveFor = (id: string) =>
    receivePrefs[id] ?? defaultCallQuality.receive;
  // The person whose screen is on stage (not one whose video I turned off).
  const presenter = people.find(
    (p) =>
      p.sharing &&
      screens.has(p.id) &&
      !(p.id !== room.current?.id && receiveFor(p.id).video === "off"),
  );
  const stageMode: CallLayout = presenter ? layout : "tiles";
  function chooseLayout(next: CallLayout) {
    setLayout(next);
    try {
      writeLocal("callLayout", next);
    } catch {
      // The choice still applies for this call.
    }
  }
  // Full screen shows only speakers, so measure microphone levels while it's on.
  const spotlight = stageMode === "spotlight";
  useEffect(() => {
    if (!spotlight) return;
    const context = new AudioContext();
    void context.resume().catch(() => {});
    // Meters must lead somewhere to be processed: a silent output, never heard.
    const silent = context.createGain();
    silent.gain.value = 0;
    silent.connect(context.destination);
    const analysers = new Map<string, AnalyserNode>();
    streams.forEach((stream, id) => {
      if (!stream.getAudioTracks().length) return;
      const analyser = context.createAnalyser();
      // About 43 ms per reading, ten readings a second, so short words count.
      analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      analyser.connect(silent);
      analysers.set(id, analyser);
    });
    const samples = new Float32Array(2048),
      lastSpoke = new Map<string, number>();
    const timer = setInterval(() => {
      const now = performance.now();
      analysers.forEach((analyser, id) => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        if (Math.sqrt(sum / samples.length) > SPEAKING_LEVEL) lastSpoke.set(id, now);
      });
      const next = new Set(
        [...lastSpoke].filter(([, at]) => now - at < SPEAKING_HOLD_MS).map(([id]) => id),
      );
      setSpeaking((previous) =>
        previous.size === next.size && [...next].every((id) => previous.has(id))
          ? previous
          : next,
      );
    }, 100);
    return () => {
      clearInterval(timer);
      void context.close();
    };
  }, [spotlight, streams]);
  // Ask each new person for my default receive quality, if it isn't "best".
  const requested = useRef(new Set<string>());
  useEffect(() => {
    if (isDefaultPreference(defaultCallQuality.receive)) return;
    for (const person of others) {
      if (requested.current.has(person.id) || receivePrefs[person.id]) continue;
      requested.current.add(person.id);
      room.current?.setReceivePreference(person.id, defaultCallQuality.receive);
    }
  }, [people]);
  function updateReceive(id: string, preference: ReceivePreference) {
    setReceivePrefs((previous) => ({ ...previous, [id]: preference }));
    room.current?.setReceivePreference(id, preference);
  }
  // Measure the connections only while the quality panel is open.
  useEffect(() => {
    if (panel !== "quality") return;
    let cancelled = false;
    const measure = () =>
      void room.current?.stats().then((next) => {
        if (!cancelled) setConnectionStats(next);
      });
    measure();
    const timer = setInterval(measure, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [panel]);
  async function toggleMic() {
    try {
      let track = config.stream.getAudioTracks()[0];
      if (isPlaceholder(track)) {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        const old = track;
        track = media.getAudioTracks()[0];
        await room.current!.replaceAudio(track);
        old?.stop();
        recorder.current?.refreshSource(room.current!.id, config.stream);
        room.current!.updateState({ mic: true });
      } else {
        track.enabled = !track.enabled;
        room.current!.updateState({ mic: track.enabled });
      }
    } catch {
      setError("Microphone unavailable. Check your browser permissions.");
    }
  }
  async function toggleCamera() {
    try {
      let track = cameraTrack.current;
      if (isPlaceholder(track)) {
        const media = await navigator.mediaDevices.getUserMedia({
          video: captureConstraints(sendQuality),
        });
        const old = track;
        track = media.getVideoTracks()[0];
        cameraTrack.current = track;
        // The camera has its own connection track, even while presenting.
        await room.current!.replaceVideo(track);
        old?.stop();
        room.current!.updateState({ camera: true });
      } else {
        track.enabled = !track.enabled;
        room.current!.updateState({ camera: track.enabled });
      }
      setStreams(new Map(room.current!.streams));
    } catch {
      setError("Camera unavailable. Check your browser permissions.");
    }
  }
  async function stopShare() {
    const media = screen.current;
    if (!media) return;
    screen.current = undefined;
    room.current!.stopScreen();
    room.current!.updateState({ sharing: false });
    media.getTracks().forEach((t) => t.stop());
  }
  async function share() {
    if (screen.current) {
      await stopShare();
      return;
    }
    try {
      // Ask for audio too: when sharing a tab, the browser offers
      // "Share tab audio", which everyone hears and recordings include.
      const media = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      screen.current = media;
      media.getVideoTracks()[0].onended = () => void stopShare();
      // Announce first, so others expect the screen when it arrives.
      room.current!.updateState({ sharing: true });
      room.current!.startScreen(media);
    } catch (error) {
      screen.current?.getTracks().forEach((t) => t.stop());
      screen.current = undefined;
      if ((error as Error).name !== "NotAllowedError")
        setError("Screen sharing is not available in this browser.");
    }
  }
  async function startRecording() {
    if (!cloudMode && destination !== "local" && !drive.connected) {
      setError(
        "Connect Google Drive before recording to this destination, or choose Local only.",
      );
      return;
    }
    if (cloudMode && (!cloud.connected || !config.host)) {
      setError("Cloud recording is available to the host after connecting a cloud coordinator in Settings."); return;
    }
    setRecordPrompt(false);
    setSaving(true);
    try {
      if (cloudMode) {
        cloudRef.current = null; setCloudSession(null);
        room.current!.allowRecorders(cloudGrant.current);
        cloudStartId.current ||= crypto.randomUUID();
        const session = await cloud.start(cloudStartId.current, config.id, config.title, cloudGrant.current);
        cloudRef.current = session; setCloudSession(session);
        if (cloudTerminal(session.status)) throw Object.assign(new Error("No cloud recorder could start. Check the cloud provider timeline in Settings."), { definitive: true });
      }
      if (!cloudMode || destination === "both") {
      const record: Recording = {
        id: crypto.randomUUID(),
        meetingId: config.id,
        title: config.title,
        createdAt: new Date().toISOString(),
        duration: 0,
        size: 0,
        mimeType: "",
        status: "recovering",
        destination: cloudMode ? "local" : destination,
        quality,
        localAvailable: true,
      };
      const instance = new MeetingRecorder(record, setError);
      recorder.current = instance;
      instance.update(peopleRef.current, room.current!.streams, room.current!.screens);
      await instance.start();
      }
      recordingRef.current = true;
      setRecording(true);
      room.current!.updateState({ recording: true });
    } catch (error) {
      recorder.current?.dispose();
      recorder.current = undefined;
      if (cloudRef.current && !cloudTerminal(cloudRef.current.status)) {
        recordingRef.current = true; setRecording(true);
        room.current?.updateState({ recording: true });
      } else if (cloudMode && cloudStartId.current && !(error as Error & { definitive?: boolean }).definitive) {
        // The start response might be lost after the coordinator accepted it.
        // Retain the id so Stop is still available and retry cannot duplicate capture.
        recordingRef.current = true; setRecording(true);
      }
      if ((error as Error & { definitive?: boolean }).definitive && (!cloudRef.current || cloudTerminal(cloudRef.current.status))) cloudStartId.current = null;
      setError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function finishRecording() {
    if (savePromise.current) return savePromise.current;
    if (!recordingRef.current && !cloudStartId.current) return;
    recordingRef.current = false;
    setRecording(false);
    setSaving(true);
    room.current?.updateState({ recording: false });
    savePromise.current = (async () => {
      try {
        if (cloudStartId.current) {
          const next = await cloud.stop(cloudStartId.current);
          cloudRef.current = next; setCloudSession(next);
          cloudStartId.current = null;
        }
        if (recorder.current) {
          const result = await recorder.current.stop();
          recorder.current = undefined;
          await onRecording(result.record, result.blob);
        }
      } catch (error) {
        recordingRef.current = true; setRecording(true);
        room.current?.updateState({ recording: true });
        setError((error as Error).message);
      } finally {
        setSaving(false);
        savePromise.current = undefined;
      }
    })();
    return savePromise.current;
  }
  async function leave() {
    if (closing.current) return;
    closing.current = true;
    if (streamer.current) await stopLive();
    await finishRecording();
    if (recordingRef.current) { closing.current = false; return; }
    room.current?.stop();
    onLeave();
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(meetingLink(config.id));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(`Share this link: ${meetingLink(config.id)}`);
    }
  }
  function enableSound() {
    document
      .querySelectorAll("video")
      .forEach((video) => void video.play().catch(() => {}));
    setBlocked(false);
  }
  function showReaction(reaction: Reaction) {
    const person = peopleRef.current.find((p) => p.id === reaction.from);
    const item: FloatingReaction = {
      id: reaction.id,
      emoji: reaction.emoji,
      name: reaction.from === room.current?.id ? "You" : person?.name || "Someone",
      left: 3 + Math.random() * 28,
    };
    setFloating((previous) => [...previous.slice(-24), item]);
    setTimeout(
      () => setFloating((previous) => previous.filter((r) => r.id !== item.id)),
      4000,
    );
  }
  /** Shows a controls change at once; the host's copy confirms or corrects it. */
  function updateControls(next: MeetingControls) {
    setControls(next);
    room.current?.setControls(next);
  }
  function toggleAllowed(emoji: string) {
    const next = controls.reactions.includes(emoji)
      ? controls.reactions.filter((r) => r !== emoji)
      : [...controls.reactions, emoji];
    updateControls({
      ...controls,
      reactions: reactionPalette.filter((r) => next.includes(r)),
    });
  }
  async function goLive() {
    if (people.some((p) => p.streaming)) {
      setLiveError("This meeting is already live on YouTube. Only one stream is allowed per meeting.");
      return;
    }
    setLiveBusy(true);
    setLiveError("");
    const stream = new YouTubeStream((reason) => {
      if (streamer.current !== stream) return;
      streamer.current = undefined;
      room.current?.updateState({ streaming: false });
      setError(reason);
    });
    try {
      await stream.start(
        {
          endpoint: liveEndpoint,
          relayKey,
          streamKey,
          meetingId: config.id,
          title: config.title,
          quality: liveQuality,
        },
        peopleRef.current,
        room.current!.streams,
        room.current!.screens,
      );
      streamer.current = stream;
      room.current!.updateState({ streaming: true });
      setLiveDialog(false);
    } catch (error) {
      await stream.stop();
      setLiveError((error as Error).message);
    } finally {
      setLiveBusy(false);
    }
  }
  async function stopLive() {
    const stream = streamer.current;
    streamer.current = undefined;
    room.current?.updateState({ streaming: false });
    await stream?.stop();
  }
  const showPanel = (value: Panel) => {
    setPanel(panel === value ? null : value);
    if (value === "chat") setUnread(0);
  };
  /** One person's tile; `withScreen` puts a presenter's screen inside it. */
  const renderTile = (
    person: Participant,
    index: number,
    withScreen: boolean,
    offstage = false,
  ) => {
    const isSelf = person.id === room.current?.id;
    // Video I chose not to receive shows the avatar, not a frozen frame.
    const receiveOff = !isSelf && receiveFor(person.id).video === "off";
    const cameraOff = !person.camera || receiveOff;
    // In the Tiles view a presenter's tile shows their screen, camera in a corner.
    const screenStream =
      withScreen && person.sharing && !receiveOff ? screens.get(person.id) : undefined;
    const blockedHandler = isSelf ? undefined : () => setBlocked(true);
    return (
      <div
        className={`participant-tile tile-${index % 6} ${person.sharing ? "sharing" : ""} ${offstage ? "tile-offstage" : ""}`}
        key={person.id}
        aria-hidden={offstage || undefined}
      >
        {screenStream && (
          <VideoElement
            stream={screenStream}
            muted={isSelf}
            className="tile-screen"
            onBlocked={blockedHandler}
          />
        )}
        <VideoElement
          stream={streams.get(person.id)}
          muted={isSelf}
          className={`${screenStream ? "tile-pip" : ""} ${cameraOff ? "video-hidden" : ""}`}
          onBlocked={blockedHandler}
        />
        {((cameraOff && !screenStream) || !streams.has(person.id)) && (
          <div className="participant-avatar">{initials(person.name)}</div>
        )}
        <span className="participant-label">
          {person.name}
          {isSelf ? " (you)" : ""}
          {person.sharing && " · Presenting"}
        </span>
        <span className={`participant-mic ${!person.mic ? "muted" : ""}`}>
          {person.mic ? <Mic size={16} /> : <MicOff size={16} />}
        </span>
        {person.recording && (
          <span className="tile-recording">
            <span className="record-dot" /> REC
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="call-shell">
      <header className="call-header">
        <Logo />
        <div className="call-heading">
          <h1>{config.title}</h1>
          <span>
            <span className="connection-dot" />
            {status} <span className="dot-separator">·</span>{" "}
            {formatDuration(elapsed)}
          </span>
        </div>
        {presenter && (
          <div className="view-switch" role="radiogroup" aria-label="Presentation view">
            {viewOptions.map(({ key, label, Icon }) => (
              <button
                key={key}
                role="radio"
                aria-checked={layout === key}
                aria-label={label}
                title={label}
                className={layout === key ? "active" : ""}
                onClick={() => chooseLayout(key)}
              >
                <Icon size={16} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
        <button className="button call-invite" onClick={() => void copy()}>
          {copied ? <Check size={17} /> : <Copy size={17} />}{" "}
          {copied ? "Copied" : "Invite people"}
        </button>
      </header>
      {recorders.length > 0 && (
        <div className="recording-banner">
          <span className="record-dot" />
          {recorders
            .map((p) => (p.id === room.current?.id ? "You" : p.name))
            .join(", ")}{" "}
          {recorders.length === 1 && recorders[0].id !== room.current?.id
            ? "is"
            : "are"}{" "}
          recording this meeting.
          {recording && (
            <button onClick={() => void finishRecording()}>
              Stop recording
            </button>
          )}
        </div>
      )}
      {liveBy && (
        <div className="recording-banner live-banner">
          <span className="live-dot">LIVE</span>
          {liveBy.id === room.current?.id ? "You are" : `${liveBy.name} is`}{" "}
          streaming this meeting to YouTube.
          {liveBy.id === room.current?.id && (
            <button onClick={() => void stopLive()}>Stop streaming</button>
          )}
        </div>
      )}
      {cloudSession && <div className="cloud-call-status" role="status"><strong>Cloud recording · {cloudSession.status}</strong><span>{cloudSession.segments.filter(p => p.status === "recording").map(p => p.providerName).join(" + ") || "Waiting for a recorder"} · {cloudSession.segments.length} segments</span>{cloudSession.status === "switching" && <span>Starting backup; keeping the current recorder active.</span>}</div>}
      {error && (
        <div className="call-error" role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss error" onClick={() => setError("")}>
            <X size={18} />
          </button>
        </div>
      )}
      {blocked && (
        <button className="audio-unlock" onClick={enableSound}>
          <Volume2 size={18} /> Click to enable meeting audio
        </button>
      )}
      <div className="call-body">
        {stageMode === "tiles" ? (
          <div className={`video-grid count-${people.length}`}>
            {people.map((person, index) => renderTile(person, index, true))}
            {people.length === 1 && (
              <div className="waiting-card">
                <div className="waiting-icon">
                  <Users size={26} />
                </div>
                <h2>You’re the first one here</h2>
                <p>Copy the invite link and send it to up to five people.</p>
                <button
                  className="button call-invite"
                  onClick={() => void copy()}
                >
                  <Copy size={17} /> Copy invite link
                </button>
                <span>Keep this tab open while you meet.</span>
              </div>
            )}
          </div>
        ) : (
          // Someone is presenting: their screen on the stage, everyone's
          // cameras in a sidebar, or (full screen) only the presenter and
          // anyone speaking, laid over the screen's corner.
          <div className={`stage stage-${stageMode}`}>
            <div className="stage-screen">
              <VideoElement
                stream={screens.get(presenter!.id)}
                muted={presenter!.id === room.current?.id}
                onBlocked={
                  presenter!.id === room.current?.id
                    ? undefined
                    : () => setBlocked(true)
                }
              />
              <span className="stage-label">
                {presenter!.id === room.current?.id
                  ? "You are presenting"
                  : `${presenter!.name} is presenting`}
              </span>
            </div>
            <div className="stage-tiles">
              {[presenter!, ...people.filter((p) => p.id !== presenter!.id)].map(
                (person) =>
                  renderTile(
                    person,
                    people.indexOf(person),
                    false,
                    stageMode === "spotlight" &&
                      person.id !== presenter!.id &&
                      !(person.mic && speaking.has(person.id)),
                  ),
              )}
            </div>
          </div>
        )}
        {/* Reactions float up here; they are never recorded or streamed. */}
        <div className="reaction-layer">
          {floating.map((r) => (
            <div className="floating-reaction" key={r.id} style={{ left: `${r.left}%` }}>
              <span className="floating-emoji" aria-hidden="true">
                {r.emoji}
              </span>
              <span className="floating-name">{r.name}</span>
              <span className="visually-hidden">
                {`${r.name} reacted: ${reactionNames[r.emoji] ?? r.emoji}`}
              </span>
            </div>
          ))}
        </div>
        {panel && (
          <aside className="call-panel">
            <div className="call-panel-heading">
              <h2>
                {panel === "chat"
                  ? "In-call messages"
                  : panel === "quality"
                    ? "Call quality"
                    : panel === "host"
                      ? "Host controls"
                      : `People (${people.length})`}
              </h2>
              <button
                aria-label="Close panel"
                className="icon-button"
                onClick={() => setPanel(null)}
              >
                <X size={20} />
              </button>
            </div>
            {panel === "chat" ? (
              <>
                <div className="chat-messages">
                  <p className="chat-note">
                    Messages are visible to everyone in the call. They are not
                    recorded or streamed, and disappear when you leave.
                  </p>
                  {messages.map((msg) => (
                    <div className="chat-message" key={msg.id}>
                      <div>
                        <strong>{msg.name}</strong>
                        {msg.role && (
                          <span className="role-badge">
                            {msg.role === "host" ? "Host" : "Co-host"}
                          </span>
                        )}
                        <time>
                          {new Date(msg.time).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                        {moderator && (
                          <button
                            className="icon-button chat-delete"
                            aria-label={`Delete message from ${msg.name}`}
                            title="Delete for everyone"
                            onClick={() => room.current?.deleteMessage(msg.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                      <p>{msg.text}</p>
                    </div>
                  ))}
                  <div ref={chatEnd} />
                </div>
                {!chatAllowed ? (
                  <p className="chat-closed">
                    {controls.chat === "off"
                      ? "The host turned chat off."
                      : "Only the host and co-hosts can send messages."}
                  </p>
                ) : (
                <form
                  className="chat-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (message.trim()) {
                      room.current?.sendChat(message);
                      setMessage("");
                    }
                  }}
                >
                  <input
                    aria-label="Message everyone"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Message everyone"
                    maxLength={2000}
                  />
                  <button
                    className="icon-button"
                    aria-label="Send message"
                    disabled={!message.trim()}
                  >
                    <Send size={18} />
                  </button>
                </form>
                )}
              </>
            ) : panel === "quality" ? (
              <div className="quality-panel">
                <section>
                  <SendQualityPicker
                    value={sendQuality}
                    onChange={setSendQuality}
                  />
                  <p className="quality-live" aria-live="polite">
                    Sending now:{" "}
                    {connectionStats && others.length
                      ? formatRate(connectionStats.sendingKbps)
                      : "nothing yet"}
                  </p>
                </section>
                <section>
                  <h3>What you receive</h3>
                  <p className="quality-panel-note">
                    Changes only this device. Each person’s browser sends you
                    less, which saves your data.
                  </p>
                  {others.length ? (
                    others.map((person) => (
                      <div className="receive-person" key={person.id}>
                        <div className="receive-person-name">
                          <span className="small-avatar">
                            {initials(person.name)}
                          </span>
                          <span>
                            {person.name}
                            <small>
                              {describeIncoming(
                                connectionStats?.incoming.get(person.id),
                                receiveFor(person.id),
                                !!connectionStats,
                              )}
                            </small>
                          </span>
                        </div>
                        <ReceivePreferencePicker
                          value={receiveFor(person.id)}
                          onChange={(next) => updateReceive(person.id, next)}
                          legend={`Quality you receive from ${person.name}`}
                          hideLegend
                        />
                      </div>
                    ))
                  ) : (
                    <p className="quality-panel-note">
                      When people join, choose the quality you receive from
                      each of them here.
                    </p>
                  )}
                </section>
              </div>
            ) : panel === "host" ? (
              <div className="quality-panel host-panel">
                <section>
                  <fieldset className="host-fieldset">
                    <legend>Reactions people can send</legend>
                    <div className="reaction-toggles">
                      {reactionPalette.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          role="checkbox"
                          aria-checked={controls.reactions.includes(emoji)}
                          aria-label={`Allow ${reactionNames[emoji]}`}
                          title={reactionNames[emoji]}
                          className={controls.reactions.includes(emoji) ? "on" : ""}
                          onClick={() => toggleAllowed(emoji)}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                    <div className="host-actions">
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          updateControls({ ...controls, reactions: [...reactionPalette] })
                        }
                      >
                        Allow all
                      </button>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => updateControls({ ...controls, reactions: [] })}
                      >
                        Turn reactions off
                      </button>
                    </div>
                  </fieldset>
                </section>
                <section>
                  <fieldset className="host-fieldset">
                    <legend>Chat</legend>
                    {Object.entries(chatModes).map(([key, label]) => (
                      <label key={key} className="host-option">
                        <input
                          type="radio"
                          name="chat-mode"
                          checked={controls.chat === key}
                          onChange={() =>
                            updateControls({ ...controls, chat: key as ChatMode })
                          }
                        />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  <button
                    type="button"
                    className="button call-invite host-button"
                    disabled={!messages.length}
                    onClick={() => room.current?.clearChat()}
                  >
                    <Trash2 size={16} /> Clear chat for everyone
                  </button>
                </section>
                <section>
                  <h3>YouTube live</h3>
                  <p className="quality-panel-note">
                    {liveBy
                      ? `${liveBy.id === room.current?.id ? "You are" : `${liveBy.name} is`} live on YouTube. Only one stream is allowed per meeting.`
                      : "Stream this meeting to YouTube as it would be recorded. Chat and reactions are not included."}
                  </p>
                  {liveBy?.id === room.current?.id ? (
                    <button
                      type="button"
                      className="button danger host-button"
                      onClick={() => void stopLive()}
                    >
                      Stop streaming
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button call-invite host-button"
                      disabled={!!liveBy}
                      onClick={() => {
                        setLiveError("");
                        setLiveDialog(true);
                      }}
                    >
                      <Radio size={16} /> Go live on YouTube
                    </button>
                  )}
                </section>
              </div>
            ) : (
              <div className="people-list">
                {people.map((person) => (
                  <div key={person.id}>
                    <span className="small-avatar">
                      {initials(person.name)}
                    </span>
                    <span>
                      {person.name}
                      {(() => {
                        const notes = [
                          person.id === room.current?.id && "You",
                          person.role === "host" && "Host",
                          person.role === "cohost" && "Co-host",
                          person.recorder && "Cloud recorder",
                        ].filter(Boolean);
                        return notes.length ? <small>{notes.join(", ")}</small> : null;
                      })()}
                    </span>
                    {isHost && person.id !== room.current?.id && !person.recorder && (
                      <button
                        className="text-button cohost-toggle"
                        onClick={() =>
                          room.current?.setCohost(person.id, person.role !== "cohost")
                        }
                      >
                        {person.role === "cohost" ? "Remove co-host" : "Make co-host"}
                      </button>
                    )}
                    {person.mic ? <Mic size={17} /> : <MicOff size={17} />}
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}
      </div>
      <footer className="call-footer">
        <div className="call-footer-info">
          <ShieldCheck size={17} />
          <span>Encrypted browser-to-browser call</span>
        </div>
        <div className="call-controls">
          <button
            className={`round-control ${!self?.mic ? "is-off" : ""}`}
            aria-label={self?.mic ? "Mute microphone" : "Unmute microphone"}
            title={self?.mic ? "Mute microphone" : "Unmute microphone"}
            onClick={() => void toggleMic()}
          >
            {self?.mic ? <Mic size={21} /> : <MicOff size={21} />}
          </button>
          <button
            className={`round-control ${!self?.camera ? "is-off" : ""}`}
            aria-label={self?.camera ? "Turn camera off" : "Turn camera on"}
            title={self?.camera ? "Turn camera off" : "Turn camera on"}
            onClick={() => void toggleCamera()}
          >
            {self?.camera ? <Video size={21} /> : <VideoOff size={21} />}
          </button>
          <span className="control-divider" />
          <button
            className={`round-control ${self?.sharing ? "active" : ""}`}
            aria-label={self?.sharing ? "Stop sharing" : "Share screen"}
            title="Share screen"
            onClick={() => void share()}
          >
            <MonitorUp size={21} />
          </button>
          <button
            className={`round-control ${recording ? "record-active" : ""}`}
            aria-label={recording ? "Stop recording" : "Record meeting"}
            title={recording ? "Stop recording" : "Record meeting"}
            disabled={saving}
            onClick={() =>
              recording ? void finishRecording() : setRecordPrompt(true)
            }
          >
            {saving ? (
              <LoaderCircle className="spin" size={21} />
            ) : recording ? (
              <Square size={20} fill="currentColor" />
            ) : (
              <Circle size={21} />
            )}
          </button>
          <div className="reaction-control">
            <button
              className={`round-control ${reactionsOpen ? "active" : ""}`}
              aria-label="Send a reaction"
              aria-expanded={reactionsOpen}
              title={controls.reactions.length ? "Send a reaction" : "Reactions are turned off"}
              disabled={!controls.reactions.length}
              onClick={() => setReactionsOpen(!reactionsOpen)}
            >
              <Smile size={21} />
            </button>
            {reactionsOpen && controls.reactions.length > 0 && (
              <div className="reaction-picker" role="toolbar" aria-label="Reactions">
                {controls.reactions.map((emoji) => (
                  <button
                    key={emoji}
                    aria-label={reactionNames[emoji]}
                    title={reactionNames[emoji]}
                    onClick={() => room.current?.react(emoji)}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            className="leave-button"
            aria-label="Leave meeting"
            title="Leave meeting"
            disabled={saving}
            onClick={() => setLeavePrompt(true)}
          >
            <PhoneOff size={23} />
          </button>
        </div>
        <div className="call-side-controls">
          <button
            className={`round-control ${panel === "people" ? "active" : ""}`}
            aria-label="Show participants"
            title="Participants"
            onClick={() => showPanel("people")}
          >
            <Users size={21} />
            <small>{people.length}</small>
          </button>
          <button
            className={`round-control ${panel === "quality" ? "active" : ""}`}
            aria-label="Call quality"
            title="Call quality"
            onClick={() => showPanel("quality")}
          >
            <SlidersHorizontal size={21} />
          </button>
          {moderator && (
            <button
              className={`round-control ${panel === "host" ? "active" : ""}`}
              aria-label="Host controls"
              title="Host controls"
              onClick={() => showPanel("host")}
            >
              <Shield size={21} />
            </button>
          )}
          <button
            className={`round-control ${panel === "chat" ? "active" : ""}`}
            aria-label="Open chat"
            title="Chat"
            onClick={() => showPanel("chat")}
          >
            <MessageSquare size={21} />
            {unread > 0 && <small>{unread}</small>}
          </button>
        </div>
      </footer>
      {liveDialog && (
        <Modal title="Go live on YouTube" onClose={() => setLiveDialog(false)}>
          <p className="modal-description">
            Streams this meeting to YouTube the way it would be recorded: the
            same layout, without chat or reactions. Everyone in the call sees
            that you’re live. Keep this tab open while streaming.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void goLive();
            }}
          >
            <label>
              YouTube stream key
              <input
                type="password"
                required
                autoComplete="off"
                value={streamKey}
                onChange={(e) => setStreamKey(e.target.value)}
                placeholder="YouTube Studio → Create → Go live → Stream"
              />
            </label>
            <p className="field-hint">
              Kept only in this tab. Anyone with your stream key can stream to
              your channel.
            </p>
            <label>
              Stream relay address
              <input
                type="url"
                required
                value={liveEndpoint}
                onChange={(e) => setLiveEndpoint(e.target.value)}
                placeholder="https://relay.your-domain.com"
              />
            </label>
            <label>
              Relay access key
              <input
                type="password"
                required
                autoComplete="off"
                value={relayKey}
                onChange={(e) => setRelayKey(e.target.value)}
              />
            </label>
            <p className="field-hint">
              Browsers can’t send video to YouTube directly, so a Gather stream
              relay forwards it. The setup guide is in cloud/README.md.
            </p>
            <RecordingQualityPicker
              value={liveQuality}
              onChange={setLiveQuality}
              legend="Stream quality"
              usage="streaming"
            />
            {liveError && (
              <p className="form-error" role="alert">
                {liveError}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setLiveDialog(false)}
              >
                Cancel
              </button>
              <button className="button primary" disabled={liveBusy}>
                {liveBusy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Radio size={17} />
                )}
                Go live
              </button>
            </div>
          </form>
        </Modal>
      )}
      {recordPrompt && (
        <Modal
          title="Record this conversation?"
          onClose={() => setRecordPrompt(false)}
        >
          <div className="dialog-icon">
            <Circle size={24} />
          </div>
          <p className="modal-description">
            Everyone will see that you’re recording. Make sure everyone is
            comfortable before you begin.
          </p>
          <RecordingDestinationPicker
            value={destination}
            onChange={setDestination}
            cloud={useCloud}
          />
          {destination !== "local" && <fieldset className="recording-engine"><legend>Where to record</legend><label><input type="radio" name="recording-engine" checked={!useCloud} onChange={() => setUseCloud(false)} />This browser</label><label><input type="radio" name="recording-engine" checked={useCloud} onChange={() => setUseCloud(true)} />Cloud with automatic failover</label></fieldset>}
          {/* Cloud recorders run on servers at the default quality; only a browser copy uses this choice. */}
          {!cloudMode || destination === "both" ? (
            <RecordingQualityPicker
              value={quality}
              onChange={setQuality}
              legend={
                cloudMode
                  ? "Quality of the copy recorded in this browser"
                  : "Recording quality"
              }
            />
          ) : (
            <p className="field-hint quality-cloud-note">
              Cloud recorders record at 720p, 30 fps, with standard audio.
            </p>
          )}
          {cloudMode && <p className="info-note">{destination === "both" ? "Your browser keeps a local copy while cloud servers record and upload segments to Drive." : "Cloud servers record this meeting and upload segments to Drive. No recording file is saved or uploaded on this device."} Recorders join visibly and add live call traffic. A handoff can overlap or leave a gap. While someone presents, the recording shows their screen large, with small tiles beside it for them and anyone speaking.</p>}
          {cloudMode && (!cloud.connected || !config.host) && <p className="cloud-warning">{!config.host ? "Only the meeting host can start cloud recording." : "Connect a cloud coordinator and verify your recording providers in Settings first."}</p>}
          {!cloudMode && <p className="info-note">
            {destination === "local"
              ? "Your recording stays on this device. You can download it from your library."
              : destination === "drive"
                ? "When you stop, your browser uploads directly to Google Drive. Temporary recovery data is removed after Google confirms the upload. If uploading fails, it stays here until you retry."
                : "When you stop, your browser uploads directly to Google Drive and keeps a local copy for playback and downloads."}{" "}
            Keep this tab open until saving finishes. To record a shared
            tab’s sound, turn on “Share tab audio” when you share.
          </p>}
          {!cloudMode && destination !== "local" && !driveConnected && (
            <div className="destination-connect" role="status">
              <p>
                {canConnectDrive
                  ? "Connect Google Drive to use this destination."
                  : "Add your Google OAuth client ID in Settings before using Drive. You can choose Local only for this recording."}
              </p>
              {canConnectDrive && (
                <button
                  className="button secondary"
                  disabled={connectingDrive}
                  onClick={() => void onConnectDrive()}
                >
                  {connectingDrive ? (
                    <LoaderCircle className="spin" size={17} />
                  ) : (
                    <DriveIcon size={17} />
                  )}
                  {connectingDrive ? "Connecting…" : "Connect Google Drive"}
                </button>
              )}
            </div>
          )}
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setRecordPrompt(false)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              disabled={
                saving ||
                connectingDrive ||
                (cloudMode ? (!cloud.connected || !config.host) : (destination !== "local" && !driveConnected))
              }
              onClick={() => void startRecording()}
            >
              <Circle size={17} />
              Start recording
            </button>
          </div>
        </Modal>
      )}
      {leavePrompt && (
        <Modal
          title={config.host ? "End this meeting?" : "Leave this meeting?"}
          onClose={() => setLeavePrompt(false)}
        >
          <p className="modal-description">
            {config.host
              ? "You’re the host. Leaving will end the meeting for everyone."
              : "You can rejoin while the host is still here."}{" "}
            {recording && "Your recording will be saved before you leave."}
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setLeavePrompt(false)}
            >
              Stay here
            </button>
            <button
              className="button danger"
              disabled={saving}
              onClick={() => void leave()}
            >
              {saving ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <PhoneOff size={17} />
              )}{" "}
              {saving
                ? "Saving…"
                : config.host
                  ? "End meeting"
                  : "Leave meeting"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
