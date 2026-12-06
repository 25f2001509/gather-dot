import Peer, {
  type DataConnection,
  type MediaConnection,
  type PeerOptions,
} from "peerjs";
import type {
  Message,
  Participant,
  ReceivePreference,
  RoomConfig,
  SendQuality,
} from "../types";
import {
  audioEncoding,
  defaultSendQuality,
  isDefaultPreference,
  parseReceivePreference,
  videoEncoding,
} from "./callQuality";
import {
  defaultIceServers,
  hasRelayServer,
  hostUnreachableMessage,
  parseIceServers,
} from "./ice";
import {
  REACTION_INTERVAL_MS,
  canReact,
  canSendChat,
  defaultControls,
  isModerator,
  parseControls,
  type MeetingControls,
} from "./meetingControls";

/** A reaction someone sent; shown briefly in the live call only. */
export interface Reaction {
  id: string;
  from: string;
  emoji: string;
}

/** What one person is sending you right now, measured from the connection. */
export interface IncomingStats {
  height?: number;
  frameRate?: number;
  videoKbps?: number;
  audioKbps?: number;
}
export interface ConnectionStats {
  incoming: Map<string, IncomingStats>;
  sendingKbps: number;
}

interface RoomEvents {
  participants: (people: Participant[]) => void;
  stream: (id: string, stream: MediaStream) => void;
  message: (message: Message) => void;
  status: (status: string) => void;
  error: (message: string) => void;
  ended: () => void;
  /** A shared screen started or stopped arriving. */
  screen?: () => void;
  /** The host or a co-host changed allowed reactions or chat rules. */
  controls?: (controls: MeetingControls) => void;
  reaction?: (reaction: Reaction) => void;
  messageDeleted?: (id: string) => void;
  chatCleared?: () => void;
}
type Packet =
  | { type: "hello"; name: string; mic: boolean; camera: boolean; room: string; recorderToken?: string }
  | { type: "roster"; people: Participant[]; controls?: MeetingControls }
  | {
      type: "state";
      mic: boolean;
      camera: boolean;
      recording: boolean;
      sharing: boolean;
      streaming?: boolean;
    }
  | { type: "chat"; text: string }
  | { type: "message"; message: Message }
  | { type: "ended" }
  | { type: "reject"; reason: string }
  // "Send me this quality." Guests address it `to` a person and the host
  // relays it with `from`, because guests only have a channel to the host.
  | { type: "prefer"; to?: string; from?: string; video: unknown; audio: unknown }
  // Moderation: co-hosts send these to the host, who checks and shares them.
  | { type: "controls"; controls: unknown }
  | { type: "react"; emoji: unknown }
  | { type: "reaction"; reaction: Reaction }
  | { type: "delete-message"; id: unknown }
  | { type: "message-deleted"; id: string }
  | { type: "clear-chat" }
  | { type: "chat-cleared" };
const MAX_PEOPLE = 6;
export class MeetingRoom {
  peer!: Peer;
  people = new Map<string, Participant>();
  streams = new Map<string, MediaStream>();
  /**
   * Shared screens, by person (including your own). A screen travels on its
   * own one-way call next to the camera call, so people keep seeing the
   * presenter's camera, and a shared tab's audio comes with it.
   */
  screens = new Map<string, MediaStream>();
  private channels = new Map<string, DataConnection>();
  private calls = new Map<string, MediaConnection>();
  private localScreen?: MediaStream;
  private outgoingScreens = new Map<string, MediaConnection>();
  private incomingScreens = new Map<string, MediaConnection>();
  private wasSharing = new Set<string>();
  /** Allowed reactions and chat rules; the host's copy is authoritative. */
  controls: MeetingControls = defaultControls;
  private lastReaction = new Map<string, number>();
  private stopped = false;
  private recorderToken?: string;
  allowRecorders(token: string) { this.recorderToken = token; }
  private hostId: string;
  private selfId: string;
  private helloTimer?: ReturnType<typeof setTimeout>;
  private heartbeats = new Set<ReturnType<typeof setTimeout>>();
  private sendQuality: SendQuality = defaultSendQuality;
  /** What each person asked to receive from me. */
  private requestsToMe = new Map<string, ReceivePreference>();
  /** What I asked each person to send me. */
  private myRequests = new Map<string, ReceivePreference>();
  private lastBytes = new Map<
    string,
    { at: number; video: number; audio: number; sent: number }
  >();
  constructor(
    public config: RoomConfig,
    private events: RoomEvents,
  ) {
    this.hostId = `gather-${config.id}`;
    this.selfId = config.host
      ? this.hostId
      : `gather-guest-${crypto.randomUUID()}`;
  }
  get id() {
    return this.selfId;
  }
  async start() {
    const options: PeerOptions = { debug: 0 };
    if (import.meta.env.VITE_PEER_HOST)
      Object.assign(options, {
        host: import.meta.env.VITE_PEER_HOST,
        port: Number(import.meta.env.VITE_PEER_PORT || 443),
        path: import.meta.env.VITE_PEER_PATH || "/",
        secure: true,
      });
    let iceServers = defaultIceServers;
    if (import.meta.env.VITE_ICE_CONFIG_URL) {
      // Without the relay, people on the same network can still connect.
      try {
        const response = await fetch(import.meta.env.VITE_ICE_CONFIG_URL, {
          credentials: "same-origin",
          signal: AbortSignal.timeout(10000),
        });
        const servers = response.ok
          ? parseIceServers(await response.json())
          : null;
        if (servers) iceServers = servers;
        else console.warn(`Call network configuration unavailable (HTTP ${response.status}); using STUN only.`);
      } catch (error) {
        console.warn("Call network configuration unavailable; using STUN only.", error);
      }
    }
    options.config = { iceServers };
    const relay = hasRelayServer(iceServers);
    if (this.stopped) return;
    this.peer = new Peer(this.selfId, options);
    const self: Participant = {
      id: this.selfId,
      name: this.config.name,
      mic: !!this.config.stream.getAudioTracks().find((t) => t.enabled),
      camera: !!this.config.stream.getVideoTracks().find((t) => t.enabled),
      recorder: !!this.config.recorderToken,
      recording: !!this.config.recorderToken,
      sharing: false,
      role: this.config.host ? "host" : undefined,
    };
    this.people.set(this.selfId, self);
    this.streams.set(this.selfId, this.config.stream);
    this.emit();
    // A missing host is reported at once (peer-unavailable), so a guest still
    // waiting here with the meeting service open couldn't reach the host.
    this.helloTimer = setTimeout(
      () =>
        this.events.error(
          this.peer.open && !this.config.host
            ? hostUnreachableMessage(relay)
            : "The room could not connect. Check your network, or ask the host to start the meeting.",
        ),
      20000,
    );
    this.peer.on("open", () => {
      if (this.config.host) {
        clearTimeout(this.helloTimer);
        this.events.status("Ready for your guests");
      } else {
        this.events.status("Connecting to the host…");
        this.attachChannel(
          this.peer.connect(this.hostId, {
            reliable: true,
            serialization: "json",
          }),
        );
      }
    });
    this.peer.on("connection", (connection) => {
      if (!this.config.host) {
        connection.close();
        return;
      }
      this.attachChannel(connection);
    });
    this.peer.on("call", (call) => {
      if (call.metadata?.room !== this.config.id || this.stopped) {
        call.close();
        return;
      }
      // Membership is distributed over the host channel before starting media.
      if (!this.people.has(call.peer)) {
        call.close();
        return;
      }
      if (call.metadata?.kind === "screen") {
        this.attachIncomingScreen(call);
        return;
      }
      call.answer(this.config.stream);
      this.attachCall(call);
    });
    this.peer.on("error", (error) => {
      const messages: Record<string, string> = {
        "peer-unavailable":
          "The host is not in this meeting yet. Ask them to start it, then join again.",
        "unavailable-id":
          "This meeting is already open in another tab. Close it there or join as a guest.",
        network:
          "The signaling service could not be reached. Check your connection.",
        webrtc:
          "Your browser could not establish the video call. Try Chrome or Edge.",
      };
      this.events.error(
        messages[error.type] || `Connection issue: ${error.message}`,
      );
    });
    this.peer.on("disconnected", () => {
      if (!this.stopped) {
        this.events.status("Reconnecting…");
        try {
          this.peer.reconnect();
        } catch {
          this.events.error(
            "Connection interrupted. Leave and rejoin the meeting.",
          );
        }
      }
    });
  }
  private emit() {
    // Drop a person's screen when they stop sharing or leave. A screen that
    // arrives before their "sharing" flag is kept, since the flag follows.
    for (const person of this.people.values())
      if (
        person.id !== this.selfId &&
        this.wasSharing.has(person.id) &&
        !person.sharing
      )
        this.dropScreen(person.id);
    for (const id of [...this.incomingScreens.keys()])
      if (!this.people.has(id)) this.dropScreen(id);
    for (const [id, call] of [...this.outgoingScreens])
      if (!this.people.has(id)) {
        call.close();
        this.outgoingScreens.delete(id);
      }
    this.wasSharing = new Set(
      [...this.people.values()].filter((p) => p.sharing).map((p) => p.id),
    );
    this.events.participants([...this.people.values()]);
  }
  private broadcast(packet: Packet) {
    this.channels.forEach((channel) => {
      if (channel.open && this.people.has(channel.peer)) channel.send(packet);
    });
  }
  private roster() {
    this.emit();
    this.broadcast({
      type: "roster",
      people: [...this.people.values()],
      controls: this.controls,
    });
  }
  private attachChannel(channel: DataConnection) {
    if (this.channels.has(channel.peer)) {
      channel.close();
      return;
    }
    this.channels.set(channel.peer, channel);
    const timer = setTimeout(() => {
      if (!this.people.has(channel.peer)) {
        channel.close();
        this.channels.delete(channel.peer);
      }
    }, 15000);
    this.heartbeats.add(timer);
    channel.on("open", () => {
      if (!this.config.host) {
        const self = this.people.get(this.selfId)!;
        channel.send({
          type: "hello",
          room: this.config.id,
          recorderToken: this.config.recorderToken,
          name: self.name,
          mic: self.mic,
          camera: self.camera,
        });
      }
    });
    channel.on("data", (raw) => {
      if (!raw || typeof raw !== "object") return;
      const packet = raw as Packet;
      if (this.config.host) {
        if (packet.type === "hello") {
          if (
            packet.room !== this.config.id ||
            typeof packet.name !== "string"
          ) {
            channel.close();
            return;
          }
          const isRecorder = !!this.recorderToken && packet.recorderToken === this.recorderToken;
          if (packet.recorderToken && !isRecorder) {
            channel.send({ type: "reject", reason: "The host has not authorized this cloud recorder." });
            setTimeout(() => channel.close(), 300);
            return;
          }
          const full = isRecorder
            ? [...this.people.values()].filter(p => p.recorder).length >= 2
            : [...this.people.values()].filter(p => !p.recorder).length >= MAX_PEOPLE;
          if (
            full &&
            !this.people.has(channel.peer)
          ) {
            channel.send({
              type: "reject",
              reason: "This room is full. Gather supports up to 6 people.",
            });
            setTimeout(() => channel.close(), 300);
            return;
          }
          clearTimeout(timer);
          this.people.set(channel.peer, {
            id: channel.peer,
            name: packet.name.slice(0, 48) || "Guest",
            mic: !!packet.mic,
            camera: !!packet.camera,
            recorder: isRecorder,
            recording: isRecorder,
            sharing: false,
          });
          this.roster();
          this.connectMedia();
        } else if (this.people.has(channel.peer)) {
          if (packet.type === "state") {
            Object.assign(this.people.get(channel.peer)!, {
              mic: !!packet.mic,
              camera: !!packet.camera,
              recording: !!packet.recording,
              sharing: !!packet.sharing,
              // One YouTube stream per meeting: a second one is refused.
              streaming:
                !!packet.streaming &&
                ![...this.people.values()].some(
                  (p) => p.streaming && p.id !== channel.peer,
                ),
            });
            this.roster();
          }
          if (packet.type === "chat" && typeof packet.text === "string")
            this.relayMessage(channel.peer, packet.text);
          if (packet.type === "react") this.acceptReaction(channel.peer, packet.emoji);
          // Only co-hosts may change controls or moderate chat.
          if (isModerator(this.people.get(channel.peer))) {
            if (packet.type === "controls") {
              const controls = parseControls(packet.controls);
              if (controls) this.applyControls(controls);
            }
            if (packet.type === "delete-message" && typeof packet.id === "string")
              this.deleteMessage(packet.id);
            if (packet.type === "clear-chat") this.clearChat();
          }
          if (packet.type === "prefer" && typeof packet.to === "string") {
            const preference = parseReceivePreference(packet);
            if (!preference) return;
            if (packet.to === this.selfId)
              this.receiveRequest(channel.peer, preference);
            else if (this.people.has(packet.to)) {
              const target = this.channels.get(packet.to);
              if (target?.open)
                target.send({ type: "prefer", from: channel.peer, ...preference });
            }
          }
        }
      } else if (channel.peer === this.hostId) {
        if (packet.type === "roster" && Array.isArray(packet.people)) {
          clearTimeout(this.helloTimer);
          clearTimeout(timer);
          const ids = new Set(packet.people.map((p) => p.id));
          this.calls.forEach((call, id) => {
            if (!ids.has(id)) {
              call.close();
              this.calls.delete(id);
              this.streams.delete(id);
            }
          });
          this.people = new Map(packet.people.map((p) => [p.id, p]));
          const controls = parseControls(packet.controls);
          if (controls) {
            this.controls = controls;
            this.events.controls?.(controls);
          }
          this.emit();
          this.connectMedia();
          this.events.status("Connected");
        }
        if (packet.type === "message") this.events.message(packet.message);
        if (packet.type === "reaction" && packet.reaction)
          this.events.reaction?.(packet.reaction);
        if (packet.type === "message-deleted" && typeof packet.id === "string")
          this.events.messageDeleted?.(packet.id);
        if (packet.type === "chat-cleared") this.events.chatCleared?.();
        if (
          packet.type === "prefer" &&
          typeof packet.from === "string" &&
          this.people.has(packet.from)
        ) {
          const preference = parseReceivePreference(packet);
          if (preference) this.receiveRequest(packet.from, preference);
        }
        if (packet.type === "ended") {
          this.stop(false);
          this.events.ended();
        }
        if (packet.type === "reject") {
          this.events.error(packet.reason);
          channel.close();
        }
      }
    });
    channel.on("close", () => {
      clearTimeout(timer);
      this.channels.delete(channel.peer);
      if (this.config.host) {
        this.people.delete(channel.peer);
        this.calls.get(channel.peer)?.close();
        this.calls.delete(channel.peer);
        this.streams.delete(channel.peer);
        this.roster();
      } else if (!this.stopped) {
        this.stop(false);
        this.events.ended();
      }
    });
    channel.on("error", () =>
      this.events.error("A participant connection was interrupted."),
    );
  }
  private connectMedia() {
    this.people.forEach((person) => {
      if (
        person.id === this.selfId ||
        (person.recorder && this.config.recorderToken) ||
        this.calls.has(person.id) ||
        this.selfId > person.id
      )
        return;
      const timer = setTimeout(() => {
        this.heartbeats.delete(timer);
        if (
          this.stopped ||
          this.calls.has(person.id) ||
          !this.people.has(person.id)
        )
          return;
        const call = this.peer.call(person.id, this.config.stream, {
          metadata: { room: this.config.id },
        });
        if (call) this.attachCall(call);
      }, 250);
      this.heartbeats.add(timer);
    });
  }
  private attachCall(call: MediaConnection) {
    if (this.calls.has(call.peer)) {
      call.close();
      return;
    }
    this.calls.set(call.peer, call);
    const timeout = setTimeout(() => {
      if (!this.streams.has(call.peer))
        this.events.error(
          "Video could not connect to a participant. A TURN relay may be needed on this network; see the setup guide.",
        );
    }, 20000);
    this.heartbeats.add(timeout);
    call.on("stream", (stream) => {
      clearTimeout(timeout);
      this.streams.set(call.peer, stream);
      this.events.stream(call.peer, stream);
      // Media is negotiated now, so sender limits can be applied.
      void this.applySenders(call.peer);
      const mine = this.myRequests.get(call.peer);
      if (mine) this.sendPreference(call.peer, mine);
      // Someone who joins while I'm presenting gets my screen too.
      this.callScreen(call.peer);
    });
    call.on("close", () => {
      clearTimeout(timeout);
      this.calls.delete(call.peer);
      this.streams.delete(call.peer);
      this.requestsToMe.delete(call.peer);
      this.lastBytes.delete(call.peer);
    });
    call.on("error", () =>
      this.events.error(
        "A video connection was interrupted. Leave and rejoin to reconnect.",
      ),
    );
  }
  updateState(
    state: Partial<
      Pick<Participant, "mic" | "camera" | "recording" | "sharing" | "streaming">
    >,
  ) {
    const self = this.people.get(this.selfId);
    if (!self) return;
    Object.assign(self, state);
    if (this.config.host) this.roster();
    else {
      this.emit();
      this.channels
        .get(this.hostId)
        ?.send({
          type: "state",
          mic: self.mic,
          camera: self.camera,
          recording: self.recording,
          sharing: self.sharing,
          streaming: !!self.streaming,
        });
    }
  }
  async replaceVideo(track: MediaStreamTrack) {
    await Promise.all(
      [...this.calls.values()].map(async (call) => {
        const sender = call.peerConnection
          ?.getSenders()
          .find((s) => s.track?.kind === "video");
        if (sender) await sender.replaceTrack(track);
      }),
    );
    this.config.stream
      .getVideoTracks()
      .forEach((t) => this.config.stream.removeTrack(t));
    this.config.stream.addTrack(track);
    // A shared screen and a camera have different sizes; rescale for each person.
    await this.applySenders();
  }
  /** Sets the quality you send to everyone, then re-applies each connection's limits. */
  setSendQuality(quality: SendQuality) {
    this.sendQuality = quality;
    return this.applySenders();
  }
  /** Asks one person to send you this quality; it changes only your connection. */
  setReceivePreference(id: string, preference: ReceivePreference) {
    if (isDefaultPreference(preference) && !this.myRequests.has(id)) return;
    this.myRequests.set(id, preference);
    this.sendPreference(id, preference);
  }
  private sendPreference(id: string, preference: ReceivePreference) {
    if (this.config.host) {
      const channel = this.channels.get(id);
      if (channel?.open)
        channel.send({ type: "prefer", from: this.selfId, ...preference });
    } else {
      const channel = this.channels.get(this.hostId);
      if (channel?.open) channel.send({ type: "prefer", to: id, ...preference });
    }
  }
  private receiveRequest(from: string, preference: ReceivePreference) {
    this.requestsToMe.set(from, preference);
    void this.applySenders(from);
  }
  /** Starts presenting: sends this screen to everyone on its own call. */
  startScreen(stream: MediaStream) {
    this.localScreen = stream;
    this.screens.set(this.selfId, stream);
    // Keep text sharp: the encoder lowers frame rate before resolution.
    stream.getVideoTracks().forEach((track) => (track.contentHint = "detail"));
    this.calls.forEach((_, id) => this.callScreen(id));
    this.events.screen?.();
  }
  stopScreen() {
    this.localScreen = undefined;
    this.screens.delete(this.selfId);
    this.outgoingScreens.forEach((call) => call.close());
    this.outgoingScreens.clear();
    this.events.screen?.();
  }
  private callScreen(id: string) {
    if (!this.localScreen || this.stopped || this.outgoingScreens.has(id)) return;
    const call = this.peer.call(id, this.localScreen, {
      metadata: { room: this.config.id, kind: "screen" },
    });
    if (!call) return;
    this.outgoingScreens.set(id, call);
    // A one-way call has no "stream" event here, so apply limits once connected.
    call.peerConnection?.addEventListener("connectionstatechange", () => {
      if (call.peerConnection?.connectionState === "connected")
        void this.applySenders(id);
    });
    call.on("close", () => {
      if (this.outgoingScreens.get(id) === call) this.outgoingScreens.delete(id);
    });
    call.on("error", () => {});
  }
  private attachIncomingScreen(call: MediaConnection) {
    this.incomingScreens.get(call.peer)?.close();
    this.incomingScreens.set(call.peer, call);
    call.answer(); // One-way: nothing is sent back on a screen call.
    call.on("stream", (stream) => {
      if (this.incomingScreens.get(call.peer) !== call) return;
      this.screens.set(call.peer, stream);
      this.events.screen?.();
    });
    call.on("close", () => {
      if (this.incomingScreens.get(call.peer) === call) this.dropScreen(call.peer);
    });
    call.on("error", () => {});
  }
  private dropScreen(id: string) {
    const call = this.incomingScreens.get(id);
    this.incomingScreens.delete(id);
    call?.close();
    if (this.screens.delete(id)) this.events.screen?.();
  }
  /** Applies send limits to each connection's encoder, camera and screen. */
  private async applySenders(only?: string) {
    await Promise.all(
      [...this.calls, ...this.outgoingScreens]
        .filter(([id]) => !only || id === only)
        .map(async ([id, call]) => {
          const request = this.requestsToMe.get(id);
          for (const sender of call.peerConnection?.getSenders() ?? []) {
            const track = sender.track;
            const params = sender.getParameters();
            // Encodings exist only after negotiation; "stream" re-applies then.
            if (!track || !params.encodings?.length) continue;
            Object.assign(
              params.encodings[0],
              track.kind === "video"
                ? videoEncoding(this.sendQuality, request, track.getSettings().height)
                : audioEncoding(this.sendQuality, request),
            );
            await sender.setParameters(params).catch(() => {});
          }
        }),
    );
  }
  /** Measures each connection: what each person sends you, and your total upload. */
  async stats(): Promise<ConnectionStats> {
    const incoming = new Map<string, IncomingStats>();
    let sendingKbps = 0;
    // Camera calls give the resolution; screen calls add to the data totals.
    const connections = [
      ...[...this.calls].map(([id, call]) => ({ id, key: id, call, camera: true })),
      ...[...this.incomingScreens, ...this.outgoingScreens].map(([id, call]) => ({
        id,
        key: `screen:${call.connectionId}`,
        call,
        camera: false,
      })),
    ];
    // In order, cameras first, so screen bytes add onto the right person.
    for (const { id, key, call, camera } of connections) {
      const connection = call.peerConnection;
      if (!connection) continue;
      const report = await connection.getStats().catch(() => undefined);
      if (!report) continue;
      let video = 0,
        audio = 0,
        sent = 0;
      const result = incoming.get(id) ?? {};
      report.forEach((entry) => {
        if (entry.type === "inbound-rtp" && entry.kind === "video") {
          video += entry.bytesReceived ?? 0;
          if (camera) {
            result.height = entry.frameHeight;
            result.frameRate = entry.framesPerSecond;
          }
        } else if (entry.type === "inbound-rtp" && entry.kind === "audio")
          audio += entry.bytesReceived ?? 0;
        else if (entry.type === "outbound-rtp") sent += entry.bytesSent ?? 0;
      });
      const now = performance.now(),
        previous = this.lastBytes.get(key);
      this.lastBytes.set(key, { at: now, video, audio, sent });
      if (previous && now > previous.at) {
        const seconds = (now - previous.at) / 1000;
        const kbps = (bytes: number) => Math.max(0, (bytes * 8) / seconds / 1000);
        result.videoKbps = (result.videoKbps ?? 0) + kbps(video - previous.video);
        result.audioKbps = (result.audioKbps ?? 0) + kbps(audio - previous.audio);
        sendingKbps += kbps(sent - previous.sent);
      }
      if (camera || incoming.has(id)) incoming.set(id, result);
    }
    return { incoming, sendingKbps };
  }
  async replaceAudio(track: MediaStreamTrack) {
    await Promise.all(
      [...this.calls.values()].map(async (call) => {
        const sender = call.peerConnection
          ?.getSenders()
          .find((s) => s.track?.kind === "audio");
        if (sender) await sender.replaceTrack(track);
      }),
    );
    this.config.stream
      .getAudioTracks()
      .forEach((t) => this.config.stream.removeTrack(t));
    this.config.stream.addTrack(track);
  }
  private relayMessage(id: string, text: string) {
    const sender = this.people.get(id);
    // The host enforces chat rules, so a changed page can't get around them.
    if (!text.trim() || !canSendChat(this.controls, sender)) return;
    const message: Message = {
      id: crypto.randomUUID(),
      name: sender?.name || "Guest",
      text: text.trim().slice(0, 2000),
      time: Date.now(),
      role: sender?.role,
    };
    this.events.message(message);
    this.broadcast({ type: "message", message });
  }
  sendChat(text: string) {
    if (this.config.host) this.relayMessage(this.selfId, text);
    else
      this.channels
        .get(this.hostId)
        ?.send({ type: "chat", text: text.slice(0, 2000) });
  }
  private get self() {
    return this.people.get(this.selfId);
  }
  /** Host only: makes someone a co-host, or back to a participant. */
  setCohost(id: string, cohost: boolean) {
    const person = this.people.get(id);
    if (!this.config.host || !person || person.recorder || id === this.selfId) return;
    person.role = cohost ? "cohost" : undefined;
    this.roster();
  }
  /** Host or co-host: sets allowed reactions and chat rules for everyone. */
  setControls(controls: MeetingControls) {
    if (this.config.host) this.applyControls(controls);
    else if (isModerator(this.self))
      this.channels.get(this.hostId)?.send({ type: "controls", controls });
  }
  private applyControls(controls: MeetingControls) {
    this.controls = controls;
    this.events.controls?.(controls);
    this.roster();
  }
  /** Sends a reaction; the host checks it is allowed and shares it. */
  react(emoji: string) {
    if (this.config.host) this.acceptReaction(this.selfId, emoji);
    else this.channels.get(this.hostId)?.send({ type: "react", emoji });
  }
  private acceptReaction(from: string, emoji: unknown) {
    if (typeof emoji !== "string" || !canReact(this.controls, emoji)) return;
    if (!this.people.has(from)) return;
    const now = Date.now();
    if (now - (this.lastReaction.get(from) ?? 0) < REACTION_INTERVAL_MS) return;
    this.lastReaction.set(from, now);
    const reaction: Reaction = { id: crypto.randomUUID(), from, emoji };
    this.events.reaction?.(reaction);
    this.broadcast({ type: "reaction", reaction });
  }
  /** Host or co-host: removes one message for everyone. */
  deleteMessage(id: string) {
    if (this.config.host) {
      this.events.messageDeleted?.(id);
      this.broadcast({ type: "message-deleted", id });
    } else if (isModerator(this.self))
      this.channels.get(this.hostId)?.send({ type: "delete-message", id });
  }
  /** Host or co-host: clears the chat for everyone. */
  clearChat() {
    if (this.config.host) {
      this.events.chatCleared?.();
      this.broadcast({ type: "chat-cleared" });
    } else if (isModerator(this.self))
      this.channels.get(this.hostId)?.send({ type: "clear-chat" });
  }
  stop(notify = true) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.helloTimer);
    this.heartbeats.forEach(clearTimeout);
    if (notify && this.config.host) this.broadcast({ type: "ended" });
    this.calls.forEach((call) => call.close());
    this.outgoingScreens.forEach((call) => call.close());
    this.incomingScreens.forEach((call) => call.close());
    this.channels.forEach((channel) => channel.close());
    this.peer?.destroy();
  }
}
