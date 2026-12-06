import { useCallback, useEffect, useRef, useState } from "react";
import {
  LayoutDashboard,
  Video,
  Film,
  Settings as SettingsIcon,
  HelpCircle,
  Plus,
  Search,
  CalendarDays,
  ChevronRight,
  ChevronDown,
  Link as LinkIcon,
  Copy,
  Check,
  HardDrive,
  CloudUpload,
  ShieldCheck,
  ExternalLink,
  FolderOpen,
  Play,
  Download,
  Trash2,
  LoaderCircle,
  X,
  CheckCircle2,
  MonitorUp,
  Grid2X2,
  List,
  Gauge,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from "lucide-react";
import type { Meeting, Page, Recording, RoomConfig, Settings } from "./types";
import {
  builtInClientId,
  migrateSettings,
  hasLocalRecording,
  finishDriveUpload,
  deleteRecording,
  formatBytes,
  formatDuration,
  initials,
  listRecordings,
  loadMeetings,
  meetingLink,
  parseRoom,
  readLocal,
  recordingBlob,
  recoverRecordings,
  roomId,
  saveRecording,
  writeLocal,
} from "./lib/storage";
import { drive, loadGoogle } from "./lib/drive";
import { DriveIcon, Logo, Modal } from "./components/ui";
import { Lobby } from "./components/Lobby";
import { Call } from "./components/Call";
import { CloudSettings, CloudLibrary } from "./components/CloudRecording";
import { RecordingDestinationPicker } from "./components/RecordingDestinationPicker";
import { RecordingQualityPicker } from "./components/RecordingQualityPicker";
import {
  ReceivePreferencePicker,
  SendQualityPicker,
} from "./components/CallQualityControls";
import { audioQualities, qualityLabel, resolutions } from "./lib/quality";

type Toast = { text: string; error?: boolean };
const pageNames: Record<Page, string> = {
  overview: "Overview",
  meetings: "Meetings",
  recordings: "Recordings",
  settings: "Settings",
};
const dateLabel = (date: string) =>
  new Date(date).toLocaleDateString([], { month: "short", day: "numeric" });
const timeLabel = (date: string) =>
  new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A room drawn as a table with six seats: the meeting capacity, with you in one of them. */
function RoomSeats({ name }: { name: string }) {
  const seat = (index: number) => (
    <span key={index} className={`seat ${index === 4 ? "is-you" : ""}`}>
      {index === 4 ? (name ? initials(name) : "You") : null}
    </span>
  );
  return (
    <div className="room-seats" aria-hidden="true">
      <div className="seat-row">{[0, 1, 2].map(seat)}</div>
      <div className="room-table">Room for 6</div>
      <div className="seat-row">{[3, 4, 5].map(seat)}</div>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<Page>("overview"),
    [settings, setSettings] = useState<Settings>(() =>
      migrateSettings(
        readLocal<Partial<Settings> & { autoUpload?: boolean }>("settings", {}),
      ),
    ),
    [meetings, setMeetings] = useState<Meeting[]>(loadMeetings),
    [recordings, setRecordings] = useState<Recording[]>([]),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all"),
    [layout, setLayout] = useState<"grid" | "list">("grid"),
    [toast, setToast] = useState<Toast | null>(null),
    [connected, setConnected] = useState(false),
    [connecting, setConnecting] = useState(false),
    [progress, setProgress] = useState<Record<string, number>>({}),
    [lobby, setLobby] = useState<{
      id: string;
      host: boolean;
      title: string;
    } | null>(null),
    [call, setCall] = useState<RoomConfig | null>(null),
    [schedule, setSchedule] = useState(false),
    [help, setHelp] = useState(false),
    [joinModal, setJoinModal] = useState(false),
    [joinValue, setJoinValue] = useState(""),
    [player, setPlayer] = useState<{ record: Recording; url: string } | null>(
      null,
    ),
    [deleting, setDeleting] = useState<Recording | null>(null),
    [cancelMeeting, setCancelMeeting] = useState<Meeting | null>(null),
    [clock, setClock] = useState(new Date());
  const uploadLocks = useRef(new Set<string>()),
    memoryBlobs = useRef(new Map<string, Blob>()),
    memoryRecords = useRef(new Map<string, Recording>()),
    toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    searchRef = useRef<HTMLInputElement>(null);
  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), error ? 9000 : 4500);
  }, []);
  const reload = useCallback(async () => {
    try {
      const records = await listRecordings();
      const merged = new Map(records.map((record) => [record.id, record]));
      memoryRecords.current.forEach((record, id) => merged.set(id, record));
      setRecordings(
        [...merged.values()].sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        ),
      );
    } catch {
      notify(
        "This browser could not open local recording storage. Use a regular browser window with storage enabled.",
        true,
      );
    }
  }, [notify]);
  useEffect(() => {
    void recoverRecordings()
      .then(reload)
      .catch(() =>
        notify(
          "Local recording storage is unavailable. Please enable browser storage.",
          true,
        ),
      );
    void loadGoogle().catch(() => {});
    const incoming = parseRoom(location.href);
    if (incoming)
      setLobby({
        id: incoming,
        host: false,
        title: "A conversation on Gather",
      });
    const timer = setInterval(() => {
      setClock(new Date());
      setConnected(drive.connected);
    }, 15000);
    const key = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      clearInterval(timer);
      clearTimeout(toastTimer.current);
      document.removeEventListener("keydown", key);
    };
  }, []);
  // Glass effects on or off, on every screen including calls.
  useEffect(() => {
    document.documentElement.dataset.glass = settings.glass ? "on" : "off";
  }, [settings.glass]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (uploadLocks.current.size) e.preventDefault();
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, []);
  function navigate(next: Page) {
    setPage(next);
    setSearch("");
    setFilter("all");
  }
  function updateSettings(next: Settings) {
    try {
      writeLocal("settings", next);
      setSettings(next);
    } catch {
      notify("Your browser could not save settings.", true);
    }
  }
  function updateMeetings(next: Meeting[]) {
    try {
      writeLocal("meetings", next);
      setMeetings(next);
    } catch {
      notify("Your browser could not save the meeting.", true);
    }
  }
  async function connect() {
    if (!settings.clientId) {
      navigate("settings");
      notify("Add your Google OAuth client ID below to connect Drive.");
      return;
    }
    setConnecting(true);
    try {
      await drive.connect(settings.clientId);
      setConnected(drive.connected);
      notify(
        `Google Drive connected${drive.user?.displayName ? ` as ${drive.user.displayName}` : ""}.`,
      );
    } catch (error) {
      notify((error as Error).message, true);
      setConnected(drive.connected);
    } finally {
      setConnecting(false);
    }
  }
  function startMeeting(meeting?: Meeting) {
    setLobby({
      id: meeting?.id || roomId(),
      host: true,
      title: meeting?.title || "A great conversation",
    });
  }
  function join() {
    const id = parseRoom(joinValue);
    if (!id) {
      notify("Paste a Gather meeting link or its full meeting code.", true);
      return;
    }
    setJoinModal(false);
    setJoinValue("");
    setLobby({
      id,
      host: false,
      title:
        meetings.find((m) => m.id === id)?.title || "A conversation on Gather",
    });
  }
  function onJoin(config: RoomConfig) {
    updateSettings({ ...settings, name: config.name });
    setLobby(null);
    setCall(config);
    if (config.host && !meetings.some((m) => m.id === config.id))
      updateMeetings([
        ...meetings,
        {
          id: config.id,
          title: config.title,
          date: new Date().toISOString(),
          duration: 30,
          status: "scheduled",
        },
      ]);
    history.replaceState(null, "", `?room=${config.id}`);
  }
  function leave() {
    if (call?.host)
      updateMeetings(
        meetings.map((m) =>
          m.id === call.id ? { ...m, status: "completed" } : m,
        ),
      );
    setCall(null);
    history.replaceState(null, "", location.pathname);
    void reload();
    notify("Meeting ended.");
  }
  async function upload(record: Recording, explicitBlob?: Blob) {
    if (uploadLocks.current.has(record.id)) return;
    if (!drive.connected) {
      notify("Connect Google Drive first, then use Save to Drive.", true);
      navigate("settings");
      return;
    }
    uploadLocks.current.add(record.id);
    setProgress((p) => ({ ...p, [record.id]: 0 }));
    const next = {
      ...record,
      destination:
        record.destination === "drive" ? ("drive" as const) : ("both" as const),
      status: "uploading" as const,
      error: undefined,
    };
    try {
      const blob =
        explicitBlob ||
        memoryBlobs.current.get(record.id) ||
        (await recordingBlob(record.id));
      if (!blob)
        throw new Error("The local video is unavailable on this device.");
      await saveRecording(next, next.destination === "both" ? blob : undefined);
      await reload();
      const result = await drive.upload(next, blob, (n) =>
        setProgress((p) => ({ ...p, [record.id]: n })),
      );
      await finishDriveUpload({
        ...next,
        status: "saved",
        driveId: result.id,
        driveUrl:
          result.webViewLink ||
          `https://drive.google.com/file/d/${encodeURIComponent(result.id)}/view`,
      });
      memoryBlobs.current.delete(record.id);
      memoryRecords.current.delete(record.id);
      notify(
        next.destination === "drive"
          ? "Saved to Google Drive. Temporary local video removed."
          : "Recording saved to Google Drive and this device.",
      );
    } catch (error) {
      const message = (error as Error).message;
      if (message.includes("session expired")) drive.expire();
      await saveRecording({ ...next, status: "error", error: message }).catch(
        () => {},
      );
      notify(message, true);
      setConnected(drive.connected);
    } finally {
      uploadLocks.current.delete(record.id);
      setProgress((p) => {
        const next = { ...p };
        delete next[record.id];
        return next;
      });
      await reload();
    }
  }
  async function onRecording(record: Recording, blob: Blob) {
    if (record.error) {
      memoryBlobs.current.set(record.id, blob);
      memoryRecords.current.set(record.id, record);
    }
    await reload();
    if (record.error) {
      setRecordings((previous) =>
        previous.some((r) => r.id === record.id)
          ? previous.map((r) => (r.id === record.id ? record : r))
          : [record, ...previous],
      );
      notify(record.error, true);
    }
    if (record.destination === "local") {
      if (!record.error) notify("Recording saved on this device.");
    } else if (drive.connected) {
      notify(
        record.destination === "drive"
          ? "Uploading to Google Drive. Keep this tab open until it finishes."
          : "Local copy saved. Uploading to Google Drive…",
      );
      void upload(record, blob);
    } else {
      const error =
        "Google Drive needs to reconnect. Your recovery copy is safe on this device; reconnect and retry the upload.";
      await saveRecording({ ...record, status: "error", error }).catch(
        () => {},
      );
      if (memoryRecords.current.has(record.id))
        memoryRecords.current.set(record.id, {
          ...record,
          status: "error",
          error,
        });
      await reload();
      notify(error, true);
    }
  }
  async function download(record: Recording) {
    const blob =
      memoryBlobs.current.get(record.id) || (await recordingBlob(record.id));
    if (!blob) {
      notify(
        "The local copy is unavailable. Open the recording in Drive.",
        true,
      );
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${record.title}.${record.mimeType.includes("mp4") ? "mp4" : "webm"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function play(record: Recording) {
    if (!hasLocalRecording(record) && record.driveUrl) {
      window.open(record.driveUrl, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const blob =
        memoryBlobs.current.get(record.id) || (await recordingBlob(record.id));
      if (!blob) {
        notify(
          "The local copy is unavailable. Open the recording in Drive.",
          true,
        );
        return;
      }
      setPlayer({ record, url: URL.createObjectURL(blob) });
    } catch {
      notify("Could not open this recording.", true);
    }
  }
  function closePlayer() {
    if (player) URL.revokeObjectURL(player.url);
    setPlayer(null);
  }
  async function removeRecording() {
    if (!deleting) return;
    try {
      await deleteRecording(deleting.id);
      memoryBlobs.current.delete(deleting.id);
      memoryRecords.current.delete(deleting.id);
      setDeleting(null);
      await reload();
      notify("Local recording deleted. Any Google Drive copy is unchanged.");
    } catch {
      notify("Could not delete the local recording.", true);
    }
  }
  async function copyLink(id: string) {
    try {
      await navigator.clipboard.writeText(meetingLink(id));
      notify("Meeting link copied. Ready to share.");
    } catch {
      notify(`Invite link: ${meetingLink(id)}`, true);
    }
  }
  const upcoming = meetings
    .filter((m) => m.status === "scheduled")
    .sort((a, b) => a.date.localeCompare(b.date));
  const visibleMeetings = meetings
    .filter(
      (m) =>
        (filter === "all" || m.status === filter) &&
        m.title.toLowerCase().includes(search.toLowerCase()),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  const visibleRecordings = recordings.filter(
    (r) =>
      r.status !== "recovering" &&
      (filter === "all" ||
        (filter === "saved" ? r.status === "saved" : hasLocalRecording(r))) &&
      r.title.toLowerCase().includes(search.toLowerCase()),
  );
  const saved = recordings.filter((r) => r.status === "saved");
  const totalMinutes = Math.round(
    recordings.reduce((sum, r) => sum + r.duration, 0) / 60,
  );
  const driveButton = (
    <button
      className="button secondary"
      disabled={connecting}
      onClick={() => void connect()}
    >
      {connecting ? (
        <LoaderCircle size={17} className="spin" />
      ) : (
        <DriveIcon size={18} />
      )}{" "}
      {connecting
        ? "Connecting…"
        : connected
          ? "Reconnect Drive"
          : "Connect Google Drive"}
    </button>
  );
  const recordingCard = (record: Recording, index: number) => (
    <article
      className={`recording-card recording-color-${index % 3}`}
      key={record.id}
    >
      <button
        className="recording-thumbnail"
        onClick={() => void play(record)}
        aria-label={
          hasLocalRecording(record)
            ? `Play ${record.title}`
            : `Open ${record.title} in Google Drive`
        }
      >
        <span className="thumbnail-avatar" aria-hidden="true">
          {initials(record.title)}
        </span>
        <span className="play-circle">
          {hasLocalRecording(record) ? (
            <Play size={20} fill="currentColor" />
          ) : (
            <ExternalLink size={20} />
          )}
        </span>
        <span className="duration-badge">
          {formatDuration(record.duration)}
        </span>
      </button>
      <div className="recording-info">
        <div className="recording-title">
          <h3>{record.title}</h3>
          <button
            className="icon-button"
            aria-label={`Delete ${record.title}`}
            disabled={record.status === "uploading"}
            onClick={() => setDeleting(record)}
          >
            <Trash2 size={16} />
          </button>
        </div>
        <p>
          {dateLabel(record.createdAt)} <span>·</span>{" "}
          {timeLabel(record.createdAt)} <span>·</span>{" "}
          {formatBytes(record.size)}
          {record.quality && (
            <>
              {" "}
              <span>·</span> {qualityLabel(record.quality)}
            </>
          )}
        </p>
        <div className="recording-bottom">
          <span
            className={`status-badge ${record.status === "saved" ? "saved" : record.status === "error" ? "failed" : ""}`}
          >
            {record.status === "saved" ? (
              <CheckCircle2 size={13} />
            ) : record.status === "uploading" ? (
              <LoaderCircle className="spin" size={13} />
            ) : (
              <HardDrive size={13} />
            )}{" "}
            {record.status === "saved"
              ? hasLocalRecording(record)
                ? "Local + Google Drive"
                : "Google Drive only"
              : record.status === "uploading"
                ? `Uploading ${progress[record.id] || 0}%`
                : record.status === "error"
                  ? "Upload needs retry"
                  : record.destination === "drive"
                    ? "Recovery copy · Drive pending"
                    : "On this device"}
          </span>
          <div>
            {hasLocalRecording(record) && (
              <button
                className="icon-button"
                aria-label={`Download ${record.title}`}
                title="Download"
                onClick={() => void download(record)}
              >
                <Download size={16} />
              </button>
            )}
            {record.status === "saved" ? (
              <a
                className="icon-button"
                href={record.driveUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="Open in Google Drive"
                title="Open in Drive"
              >
                <ExternalLink size={16} />
              </a>
            ) : (
              <button
                className="icon-button purple"
                aria-label={`Save ${record.title} to Drive`}
                title="Save to Drive"
                disabled={record.status === "uploading"}
                onClick={() => void upload(record)}
              >
                <CloudUpload size={17} />
              </button>
            )}
          </div>
        </div>
        {record.error && <p className="recording-error">{record.error}</p>}
      </div>
      {record.status === "uploading" && (
        <div className="upload-progress">
          <span style={{ width: `${progress[record.id] || 0}%` }} />
        </div>
      )}
    </article>
  );
  if (call)
    return (
      <>
        <Call
          config={call}
          onLeave={leave}
          onRecording={onRecording}
          driveConnected={connected}
          defaultDestination={settings.recordingDestination}
          defaultQuality={settings.recordingQuality}
          defaultCallQuality={settings.callQuality}
          onConnectDrive={connect}
          canConnectDrive={!!settings.clientId}
          connectingDrive={connecting}
        />
        {toast && (
          <div
            className={`toast ${toast.error ? "toast-error" : ""}`}
            role="status"
          >
            {toast.error ? (
              <HelpCircle size={19} />
            ) : (
              <CheckCircle2 size={19} />
            )}
            <span>{toast.text}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
            >
              <X size={16} />
            </button>
          </div>
        )}
      </>
    );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button
          className="brand-button"
          aria-label="Gather home"
          onClick={() => navigate("overview")}
        >
          <Logo />
        </button>
        <nav aria-label="Main">
          {(
            [
              { id: "overview", icon: LayoutDashboard },
              { id: "meetings", icon: Video },
              { id: "recordings", icon: Film },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              className={`nav-link ${page === item.id ? "selected" : ""}`}
              onClick={() => navigate(item.id)}
            >
              <item.icon size={20} />
              {pageNames[item.id]}
              {item.id === "recordings" && recordings.length > 0 && (
                <span className="nav-count">{recordings.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            className={`nav-link ${page === "settings" ? "selected" : ""}`}
            onClick={() => navigate("settings")}
          >
            <SettingsIcon size={19} />
            Settings
          </button>
          <button className="nav-link" onClick={() => setHelp(true)}>
            <HelpCircle size={19} />
            Help & getting started
          </button>
          <button className="profile" onClick={() => navigate("settings")}>
            <span className="profile-avatar">
              {initials(settings.name || "My workspace")}
            </span>
            <div>
              {settings.name || "Add your name"}
              <small>Profile and settings</small>
            </div>
            <ChevronRight size={16} />
          </button>
        </div>
      </aside>
      <div className="main-wrapper">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <ChevronRight size={14} />
            <span>{pageNames[page]}</span>
          </div>
          <div className="topbar-right">
            <div className="header-search">
              <Search size={17} />
              <input
                ref={searchRef}
                aria-label="Search meetings and recordings"
                placeholder="Search your workspace"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (page === "overview" || page === "settings")
                    setPage("recordings");
                }}
              />
              <kbd>/</kbd>
            </div>
            <span className="topbar-divider" />
            <button
              className="icon-button help-top"
              aria-label="Help"
              onClick={() => setHelp(true)}
            >
              <HelpCircle size={21} />
            </button>
            <button
              className="top-avatar"
              aria-label="Your profile settings"
              onClick={() => navigate("settings")}
            >
              {initials(settings.name || "My workspace")}
            </button>
          </div>
        </header>
        <main>
          <div className="page-heading">
            <div>
              <h1>
                {page === "overview"
                  ? settings.name
                    ? `Hello, ${settings.name.split(" ")[0]}.`
                    : "Welcome to Gather."
                  : pageNames[page]}
              </h1>
              <p>
                {page === "overview"
                  ? "Start a meeting, join one with a link, or pick up a recording."
                  : page === "meetings"
                    ? "Scheduled and past meetings, with links ready to share."
                    : page === "recordings"
                      ? "Play, download, or save your recordings to Google Drive."
                      : "Your name, Google Drive, and where recordings are kept."}
              </p>
            </div>
            {page === "overview" ? (
              <div className="today-label">
                <CalendarDays size={17} />
                {clock.toLocaleDateString([], {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </div>
            ) : page === "meetings" ? (
              <button
                className="button primary"
                onClick={() => setSchedule(true)}
              >
                <Plus size={18} />
                Schedule meeting
              </button>
            ) : page === "recordings" ? (
              <span className="collection-count">
                {recordings.length}{" "}
                {recordings.length === 1 ? "recording" : "recordings"} in your
                library
              </span>
            ) : null}
          </div>
          {page === "overview" && (
            <>
              <div className="welcome-grid">
                <section className="hero-card" aria-labelledby="hero-title">
                  <div className="hero-content">
                    <h2 id="hero-title">Start a meeting, or join one.</h2>
                    <p>
                      Each room seats six. Share the link, record when you’re
                      ready, and keep it on this device or in your Google
                      Drive.
                    </p>
                    <div className="hero-actions">
                      <button
                        className="button hero-start"
                        onClick={() => startMeeting()}
                      >
                        <Video size={19} />
                        New meeting
                      </button>
                      <form
                        className="join-inline"
                        onSubmit={(e) => {
                          e.preventDefault();
                          join();
                        }}
                      >
                        <LinkIcon size={17} />
                        <input
                          aria-label="Meeting link or code"
                          placeholder="Paste a link or code"
                          value={joinValue}
                          onChange={(e) => setJoinValue(e.target.value)}
                        />
                        <button disabled={!joinValue.trim()}>Join</button>
                      </form>
                    </div>
                  </div>
                  <RoomSeats name={settings.name} />
                </section>
                <section className="drive-card">
                  <div className="drive-card-top">
                    <span className="drive-logo-box">
                      <DriveIcon size={31} />
                    </span>
                    <span
                      className={`connection-badge ${connected ? "is-connected" : ""}`}
                    >
                      <span />
                      {connected ? "Connected" : "Not connected"}
                    </span>
                  </div>
                  <h2>Save recordings to Google Drive</h2>
                  <p>
                    {connected
                      ? `Recordings save directly to ${drive.user?.emailAddress || "your Google Drive"} when you stop recording.`
                      : "Connect your Drive and recordings upload there as soon as you stop recording."}
                  </p>
                  <ul className="drive-benefits">
                    <li>
                      <Check size={15} /> Uploads straight from your browser
                    </li>
                    <li>
                      <Check size={15} /> Stays in your own account
                    </li>
                  </ul>
                  {connected ? (
                    <a
                      className="button secondary full-width"
                      href={drive.folderUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <FolderOpen size={17} />
                      Open Google Drive
                      <ExternalLink size={15} />
                    </a>
                  ) : (
                    <button
                      className="button secondary full-width"
                      disabled={connecting}
                      onClick={() => void connect()}
                    >
                      {connecting ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : (
                        <DriveIcon size={18} />
                      )}{" "}
                      {connecting ? "Connecting…" : "Connect Google Drive"}
                    </button>
                  )}
                  <div className="drive-caption">
                    <ShieldCheck size={13} /> Only files created with Gather
                  </div>
                </section>
              </div>
              <dl className="stats-row">
                <div>
                  <dt>Meetings</dt>
                  <dd>{meetings.length}</dd>
                </div>
                <div>
                  <dt>Time recorded</dt>
                  <dd>
                    {totalMinutes}
                    <small>min</small>
                  </dd>
                </div>
                <div>
                  <dt>Saved to Google Drive</dt>
                  <dd>
                    {saved.length}
                    <small>{saved.length === 1 ? "recording" : "recordings"}</small>
                  </dd>
                </div>
              </dl>
              <section className="section-block">
                <div className="section-heading">
                  <h2>
                    Coming up
                    {upcoming.length > 0 && (
                      <span className="count-chip">{upcoming.length}</span>
                    )}
                  </h2>
                  <button
                    className="text-button"
                    onClick={() => setSchedule(true)}
                  >
                    <Plus size={16} />
                    Schedule a meeting
                  </button>
                </div>
                {upcoming.length ? (
                  <div className="upcoming-list">
                    {upcoming.slice(0, 3).map((meeting) => (
                      <div className="meeting-row" key={meeting.id}>
                        <span className="meeting-date">
                          <strong>{new Date(meeting.date).getDate()}</strong>
                          <small>
                            {new Date(meeting.date).toLocaleDateString([], {
                              month: "short",
                            })}
                          </small>
                        </span>
                        <div>
                          <h3>{meeting.title}</h3>
                          <p>
                            {timeLabel(meeting.date)} <span>·</span>{" "}
                            {meeting.duration} min
                          </p>
                        </div>
                        <button
                          className="icon-button"
                          title="Copy meeting link"
                          aria-label={`Copy link for ${meeting.title}`}
                          onClick={() => void copyLink(meeting.id)}
                        >
                          <Copy size={17} />
                        </button>
                        <button
                          className="button secondary small"
                          onClick={() => startMeeting(meeting)}
                        >
                          Start meeting
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="upcoming-empty">
                    <span className="empty-icon">
                      <CalendarDays size={22} />
                    </span>
                    <div>
                      <h3>Nothing scheduled</h3>
                      <p>
                        Start a meeting now, or schedule one and share its
                        link ahead of time.
                      </p>
                    </div>
                    <button
                      className="button secondary small"
                      onClick={() => setSchedule(true)}
                    >
                      <Plus size={16} />
                      Schedule meeting
                    </button>
                  </div>
                )}
              </section>
              <section className="section-block">
                <div className="section-heading">
                  <h2>Recent recordings</h2>
                  <button
                    className="text-button muted-text"
                    onClick={() => navigate("recordings")}
                  >
                    View all recordings
                    <ChevronRight size={16} />
                  </button>
                </div>
                {recordings.filter((r) => r.status !== "recovering").length ? (
                  <div className="recordings-grid">
                    {recordings
                      .filter((r) => r.status !== "recovering")
                      .slice(0, 3)
                      .map(recordingCard)}
                  </div>
                ) : (
                  <div className="recordings-empty">
                    <span className="empty-icon">
                      <Film size={22} />
                    </span>
                    <div>
                      <h3>No recordings yet</h3>
                      <p>
                        Press Record during a meeting. Recordings show up here,
                        ready to play, download, or save to Drive.
                      </p>
                    </div>
                    <button
                      className="button secondary small"
                      onClick={() => startMeeting()}
                    >
                      <Video size={16} />
                      Start your first meeting
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
          {page === "meetings" && (
            <>
              <div className="list-toolbar">
                <div className="tabs">
                  {[
                    ["all", "All meetings"],
                    ["scheduled", "Upcoming"],
                    ["completed", "Completed"],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      className={filter === value ? "active" : ""}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  className="button secondary small"
                  onClick={() => setJoinModal(true)}
                >
                  <LinkIcon size={16} />
                  Join with a link
                </button>
              </div>
              {visibleMeetings.length ? (
                <div className="meeting-list-card">
                  {visibleMeetings.map((meeting) => (
                    <div className="meeting-row" key={meeting.id}>
                      <span className="meeting-date">
                        <strong>{new Date(meeting.date).getDate()}</strong>
                        <small>
                          {new Date(meeting.date).toLocaleDateString([], {
                            month: "short",
                          })}
                        </small>
                      </span>
                      <div>
                        <h3>{meeting.title}</h3>
                        <p>
                          {dateLabel(meeting.date)} <span>·</span>{" "}
                          {timeLabel(meeting.date)} <span>·</span>{" "}
                          {meeting.duration} min
                        </p>
                      </div>
                      <span
                        className={`status-badge ${meeting.status === "completed" ? "saved" : ""}`}
                      >
                        {meeting.status === "completed"
                          ? "Completed"
                          : "Scheduled"}
                      </span>
                      <button
                        className="icon-button"
                        title="Copy link"
                        aria-label={`Copy link for ${meeting.title}`}
                        onClick={() => void copyLink(meeting.id)}
                      >
                        <Copy size={17} />
                      </button>
                      <button
                        className="icon-button"
                        title="Remove meeting"
                        aria-label={`Remove ${meeting.title}`}
                        onClick={() => setCancelMeeting(meeting)}
                      >
                        <Trash2 size={17} />
                      </button>
                      <button
                        className="button secondary small"
                        onClick={() => startMeeting(meeting)}
                      >
                        {meeting.status === "completed"
                          ? "Meet again"
                          : "Start meeting"}
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="large-empty">
                  <span className="empty-icon">
                    <CalendarDays size={32} />
                  </span>
                  <h2>{search ? "No matching meetings" : "No meetings yet"}</h2>
                  <p>
                    {search
                      ? "Try a different meeting name."
                      : "Schedule a conversation, or start one right now."}
                  </p>
                  <div>
                    <button
                      className="button primary"
                      onClick={() => startMeeting()}
                    >
                      <Video size={18} />
                      New meeting
                    </button>
                    <button
                      className="button secondary"
                      onClick={() => setSchedule(true)}
                    >
                      <CalendarDays size={18} />
                      Schedule meeting
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          {page === "recordings" && (
            <>
              <CloudLibrary />
              <div className="recordings-drive-strip">
                <span className="drive-logo-box">
                  <DriveIcon size={24} />
                </span>
                <div>
                  <strong>
                    {connected
                      ? "Google Drive is connected"
                      : "Your recordings, right where you need them."}
                  </strong>
                  <p>
                    {connected
                      ? `Saving to Gather Recordings · ${drive.user?.emailAddress || "Your Drive"}`
                      : "Connect Google Drive to save and access your recordings anywhere."}
                  </p>
                </div>
                {connected ? (
                  <a
                    className="button secondary small"
                    href={drive.folderUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open Drive
                    <ExternalLink size={14} />
                  </a>
                ) : (
                  driveButton
                )}
              </div>
              <div className="list-toolbar">
                <div className="tabs">
                  {[
                    ["all", "All recordings"],
                    ["saved", "On Google Drive"],
                    ["local", "On this device"],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      className={filter === value ? "active" : ""}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="layout-switch">
                  <button
                    aria-label="Grid view"
                    className={layout === "grid" ? "active" : ""}
                    onClick={() => setLayout("grid")}
                  >
                    <Grid2X2 size={17} />
                  </button>
                  <button
                    aria-label="List view"
                    className={layout === "list" ? "active" : ""}
                    onClick={() => setLayout("list")}
                  >
                    <List size={18} />
                  </button>
                </div>
              </div>
              {visibleRecordings.length ? (
                <div
                  className={
                    layout === "grid" ? "recordings-grid" : "recordings-list"
                  }
                >
                  {visibleRecordings.map(recordingCard)}
                </div>
              ) : (
                <div className="large-empty">
                  <span className="empty-icon">
                    <Film size={28} />
                  </span>
                  <h2>
                    {search ? "No recordings found" : "No recordings yet"}
                  </h2>
                  <p>
                    {search
                      ? "Try a different meeting name."
                      : "Start a meeting and press Record. Your recordings will appear here."}
                  </p>
                  <button
                    className="button primary"
                    onClick={() => startMeeting()}
                  >
                    <Video size={18} />
                    Start a meeting
                  </button>
                </div>
              )}
            </>
          )}
          {page === "settings" && (
            <div className="settings-stack">
              <section className="settings-card">
                <div className="settings-card-heading">
                  <span className="stat-icon lavender">
                    <UserRound size={22} />
                  </span>
                  <div>
                    <h2>Your profile</h2>
                    <p>Your name is shown to others in a meeting.</p>
                  </div>
                </div>
                <label>
                  Display name
                  <input
                    value={settings.name}
                    onChange={(e) =>
                      updateSettings({
                        ...settings,
                        name: e.target.value.slice(0, 48),
                      })
                    }
                    placeholder="Your name"
                    maxLength={48}
                  />
                </label>
              </section>
              <section className="settings-card">
                <div className="settings-card-heading">
                  <span className="stat-icon lavender">
                    <Sparkles size={22} />
                  </span>
                  <div>
                    <h2>Appearance</h2>
                    <p>How Gather looks on this device.</p>
                  </div>
                </div>
                <div className="setting-switch">
                  <div>
                    <strong>Glass effects</strong>
                    <p>
                      Frosted, see-through panels. Turn off for solid panels,
                      which some people find easier to read.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="switch"
                    aria-checked={settings.glass}
                    aria-label="Glass effects"
                    onClick={() =>
                      updateSettings({ ...settings, glass: !settings.glass })
                    }
                  >
                    <span />
                  </button>
                </div>
                <p className="field-hint">
                  In Chrome and Edge, glass also turns off when your device’s
                  Reduce transparency setting is on.
                </p>
              </section>
              <section className="settings-card">
                <div className="settings-card-heading">
                  <span className="drive-logo-box">
                    <DriveIcon size={29} />
                  </span>
                  <div>
                    <h2>Google Drive</h2>
                    <p>Save recordings directly to your own Google Drive.</p>
                  </div>
                  <span
                    className={`connection-badge ${connected ? "is-connected" : ""}`}
                  >
                    <span />
                    {connected ? "Connected" : "Not connected"}
                  </span>
                </div>
                {connected && (
                  <div className="connected-account">
                    <CheckCircle2 size={20} />
                    <div>
                      <strong>
                        {drive.user?.displayName || "Google account"}
                      </strong>
                      <p>{drive.user?.emailAddress}</p>
                    </div>
                    <button
                      className="text-button"
                      onClick={() => {
                        drive.disconnect();
                        setConnected(false);
                        notify(
                          "Google Drive disconnected. Your files are unchanged.",
                        );
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                )}
                <div className="recording-destination-setting">
                  <RecordingDestinationPicker
                    value={settings.recordingDestination}
                    onChange={(recordingDestination) =>
                      updateSettings({ ...settings, recordingDestination })
                    }
                    legend="Default recording destination"
                  />
                  <p className="field-hint">
                    You can change this for each recording. Drive uploads begin
                    when you stop recording. Drive-only mode removes temporary
                    local video after a successful upload; failed uploads keep a
                    recovery copy.
                  </p>
                </div>
                {!builtInClientId && (
                  <>
                    <label>
                      Google OAuth client ID
                      <input
                        value={settings.clientId}
                        onChange={(e) => {
                          if (connected) {
                            drive.disconnect();
                            setConnected(false);
                          }
                          updateSettings({
                            ...settings,
                            clientId: e.target.value.trim(),
                          });
                        }}
                        placeholder="Your client ID ending in .apps.googleusercontent.com"
                        spellCheck={false}
                      />
                    </label>
                    <p className="field-hint">
                      A public client ID, never a client secret. This is a
                      one-time setup for your app.
                    </p>
                  </>
                )}
                <div className="settings-connect">
                  {driveButton}
                  <span>
                    <ShieldCheck size={14} /> Access is limited to files Gather
                    creates.
                  </span>
                </div>
                {!builtInClientId && (
                  <details className="setup-guide" open={!settings.clientId}>
                    <summary>
                      How to connect your Google Drive
                      <ChevronDown size={17} />
                    </summary>
                    <ol>
                      <li>
                        Open{" "}
                        <a
                          href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Google Cloud Console
                        </a>
                        , create or select a project, and enable the Google Drive
                        API.
                      </li>
                      <li>
                        Configure the Google Auth Platform consent screen. While
                        your app is in testing, add your Google account as a test
                        user.
                      </li>
                      <li>
                        Create an OAuth client with the application type{" "}
                        <strong>Web application</strong>. Add this authorized
                        JavaScript origin:<code>{location.origin}</code>
                      </li>
                      <li>
                        Paste the client ID above, then click{" "}
                        <strong>Connect Google Drive</strong> and approve access.
                      </li>
                    </ol>
                    <p>
                      Gather creates a “Gather Recordings” folder on your first
                      upload. Google sign-in may need to be renewed for long
                      meetings. You can always retry an upload from your library.
                    </p>
                    <a
                      href="https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Google’s setup guide <ExternalLink size={13} />
                    </a>
                  </details>
                )}
              </section>
              <section className="settings-card">
                <div className="settings-card-heading">
                  <span className="stat-icon lavender">
                    <SlidersHorizontal size={22} />
                  </span>
                  <div>
                    <h2>Recording quality</h2>
                    <p>
                      Resolution, frame rate, and audio for new recordings. You
                      can change it each time you record.
                    </p>
                  </div>
                </div>
                <RecordingQualityPicker
                  value={settings.recordingQuality}
                  onChange={(recordingQuality) =>
                    updateSettings({ ...settings, recordingQuality })
                  }
                  legend="Default for new recordings"
                />
              </section>
              <section className="settings-card">
                <div className="settings-card-heading">
                  <span className="stat-icon lavender">
                    <Gauge size={22} />
                  </span>
                  <div>
                    <h2>Call quality</h2>
                    <p>
                      Defaults for every call. Change them during a call from
                      the quality button, including for each person.
                    </p>
                  </div>
                </div>
                <SendQualityPicker
                  value={settings.callQuality.send}
                  onChange={(send) =>
                    updateSettings({
                      ...settings,
                      callQuality: { ...settings.callQuality, send },
                    })
                  }
                />
                <ReceivePreferencePicker
                  value={settings.callQuality.receive}
                  onChange={(receive) =>
                    updateSettings({
                      ...settings,
                      callQuality: { ...settings.callQuality, receive },
                    })
                  }
                  legend="What you receive from others"
                />
                <p className="field-hint">
                  Receiving less saves data on your device: each person’s
                  browser sends you a smaller stream. It doesn’t change what
                  anyone else sees.
                </p>
              </section>
              <CloudSettings />
              <section className="settings-card compact-settings">
                <div>
                  <HardDrive size={22} />
                  <h2>Your local library</h2>
                </div>
                <p>
                  Meetings and recovery copies are stored in this browser.
                  Google Drive copies stay in your account. Clearing browser
                  data removes your local library.
                </p>
                <span className="storage-summary">
                  {recordings.filter(hasLocalRecording).length} local recordings{" "}
                  <span>·</span>{" "}
                  {formatBytes(
                    recordings
                      .filter(hasLocalRecording)
                      .reduce((sum, r) => sum + r.size, 0),
                  )}{" "}
                  stored on this device
                </span>
              </section>
            </div>
          )}
        </main>
        <footer className="dashboard-footer">
          <span>
            <ShieldCheck size={15} />
            Calls connect browser to browser. Recordings stay on this device or
            in your own Google Drive.
          </span>
          <span className="footer-mark">
            gather<span className="logo-dot">.</span>
          </span>
        </footer>
      </div>
      {lobby && (
        <Lobby
          {...lobby}
          settings={settings}
          onClose={() => {
            setLobby(null);
            history.replaceState(null, "", location.pathname);
          }}
          onJoin={onJoin}
        />
      )}
      {schedule && (
        <ScheduleModal
          onClose={() => setSchedule(false)}
          onSave={(meeting) => {
            updateMeetings([...meetings, meeting]);
            setSchedule(false);
            notify("Meeting scheduled. Copy its link to invite your people.");
          }}
        />
      )}
      {joinModal && (
        <Modal title="Join a conversation" onClose={() => setJoinModal(false)}>
          <p className="modal-description">
            Paste the meeting link your host shared with you.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              join();
            }}
          >
            <label>
              Meeting link or code
              <input
                value={joinValue}
                onChange={(e) => setJoinValue(e.target.value)}
                placeholder="https://…/?room=…"
                required
              />
            </label>
            <div className="modal-actions">
              <button className="button primary" type="submit">
                <Video size={17} />
                Continue to meeting
              </button>
            </div>
          </form>
        </Modal>
      )}
      {player && (
        <Modal title={player.record.title} onClose={closePlayer} wide>
          <video
            className="recording-player"
            src={player.url}
            controls
            autoPlay
            playsInline
          />
          <div className="player-details">
            <span>
              {dateLabel(player.record.createdAt)} ·{" "}
              {formatDuration(player.record.duration)} ·{" "}
              {formatBytes(player.record.size)}
              {player.record.quality &&
                ` · ${resolutions[player.record.quality.resolution].label}, ${player.record.quality.frameRate} fps, ${audioQualities[player.record.quality.audio].label.toLowerCase()} audio`}
            </span>
            <button
              className="button secondary small"
              onClick={() => void download(player.record)}
            >
              <Download size={16} />
              Download
            </button>
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal
          title={
            deleting.localAvailable === false
              ? "Remove this recording from the library?"
              : "Delete this local recording?"
          }
          onClose={() => setDeleting(null)}
        >
          <p className="modal-description">
            “{deleting.title}” will be removed from this browser. Any copy
            already saved to Google Drive will remain there.
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setDeleting(null)}
            >
              Keep recording
            </button>
            <button
              className="button danger"
              onClick={() => void removeRecording()}
            >
              <Trash2 size={17} />
              {deleting.localAvailable === false
                ? "Remove library entry"
                : "Delete local copy"}
            </button>
          </div>
        </Modal>
      )}
      {cancelMeeting && (
        <Modal
          title="Remove this meeting?"
          onClose={() => setCancelMeeting(null)}
        >
          <p className="modal-description">
            “{cancelMeeting.title}” will be removed from your schedule.
            Previously shared links cannot be revoked, but participants cannot
            join unless a host starts the room.
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setCancelMeeting(null)}
            >
              Keep meeting
            </button>
            <button
              className="button danger"
              onClick={() => {
                updateMeetings(
                  meetings.filter((m) => m.id !== cancelMeeting.id),
                );
                setCancelMeeting(null);
                notify("Meeting removed from your schedule.");
              }}
            >
              Remove meeting
            </button>
          </div>
        </Modal>
      )}
      {help && (
        <Modal
          title="Getting started with Gather"
          onClose={() => setHelp(false)}
        >
          <div className="help-steps">
            <div>
              <Video />
              <section>
                <h3>Start a conversation</h3>
                <p>
                  Create a meeting, choose your camera and microphone, and share
                  the invite link. Rooms support up to 6 people. Keep the host’s
                  tab open.
                </p>
              </section>
            </div>
            <div>
              <ShieldCheck />
              <section>
                <h3>Run the meeting</h3>
                <p>
                  The host can make co-hosts from People. In Host controls,
                  the host and co-hosts choose which reactions people can send
                  and who can chat, and can go live on YouTube (one stream per
                  meeting). Reactions and chat stay in the call: they are never
                  recorded or streamed.
                </p>
              </section>
            </div>
            <div>
              <MonitorUp />
              <section>
                <h3>Make it feel like you’re there</h3>
                <p>
                  Share your screen, send a message, and switch your camera or
                  microphone on and off whenever you need. While someone
                  presents, choose Sidebar, Full screen, or Tiles at the top of
                  the call to see it your way. Use Call quality to
                  choose what you send, and what you receive from each person
                  to save or spend data.
                </p>
              </section>
            </div>
            <div>
              <Film />
              <section>
                <h3>Keep the good stuff</h3>
                <p>
                  Use Record to capture the meeting’s video and microphone
                  audio. Choose 480p to 4K, 30 or 60 fps, and four audio
                  levels in Settings or each time you record. Everyone sees a
                  recording notice. While someone presents, the recording
                  shows their screen large, with small tiles beside it for them
                  and anyone speaking. To include a shared tab’s sound, turn on
                  “Share tab audio” when you share. Stop
                  recording before closing the tab.
                </p>
              </section>
            </div>
            <div>
              <DriveIcon />
              <section>
                <h3>Give it a home in Drive</h3>
                <p>
                  Choose Local only, Google Drive only, or Both before
                  recording. Connect Google Drive in Settings for Drive uploads.
                  If your session expires or an upload fails, reconnect and
                  retry from Recordings.
                </p>
              </section>
            </div>
          </div>
          <div className="info-note">
            This app uses peer-to-peer calls and browser storage. Meetings on
            restricted networks may need a TURN relay configured by the app
            owner. Library items don’t sync between devices until saved to
            Drive. If this site is private, guests need access before they
            can join.
          </div>
        </Modal>
      )}
      {toast && (
        <div
          className={`toast ${toast.error ? "toast-error" : ""}`}
          role="status"
        >
          {toast.error ? <HelpCircle size={19} /> : <CheckCircle2 size={19} />}
          <span>{toast.text}</span>
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
function ScheduleModal({
  onClose,
  onSave,
}: {
  onClose: () => void;
  onSave: (meeting: Meeting) => void;
}) {
  const [title, setTitle] = useState(""),
    [date, setDate] = useState(() => {
      const d = new Date(Date.now() + 3600000);
      d.setMinutes(0, 0, 0);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:00`;
    }),
    [duration, setDuration] = useState("30"),
    [error, setError] = useState("");
  return (
    <Modal title="Make time to connect" onClose={onClose}>
      <p className="modal-description">
        A conversation worth looking forward to. Save a meeting and share the
        link with your people.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (
            !Number.isFinite(new Date(date).getTime()) ||
            new Date(date).getTime() < Date.now()
          ) {
            setError("Choose a date and time in the future.");
            return;
          }
          onSave({
            id: roomId(),
            title: title.trim(),
            date: new Date(date).toISOString(),
            duration: Number(duration),
            status: "scheduled",
          });
        }}
      >
        <label>
          Meeting name
          <input
            placeholder="e.g. Friday catch-up"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={100}
            required
          />
        </label>
        <div className="form-row">
          <label>
            Date & time
            <input
              type="datetime-local"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </label>
          <label>
            Duration
            <select
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            >
              <option value="15">15 minutes</option>
              <option value="30">30 minutes</option>
              <option value="45">45 minutes</option>
              <option value="60">1 hour</option>
              <option value="90">1.5 hours</option>
            </select>
          </label>
        </div>
        <p className="field-hint">
          Times use your device’s timezone:{" "}
          {Intl.DateTimeFormat().resolvedOptions().timeZone}. This saves to your
          Gather schedule.
        </p>
        {error && <p className="form-error">{error}</p>}
        <div className="modal-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="button primary"
            type="submit"
            disabled={!title.trim()}
          >
            <CalendarDays size={17} />
            Schedule meeting
          </button>
        </div>
      </form>
    </Modal>
  );
}
