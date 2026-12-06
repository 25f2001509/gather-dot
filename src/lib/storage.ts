import type { Meeting, Recording, Settings } from "../types";
import { defaultQuality, normalizeQuality } from "./quality";
import { defaultCallQuality, normalizeCallQuality } from "./callQuality";

/**
 * A Google OAuth client ID the site owner set at build time. When present it
 * always wins over a saved value, and users never see or edit it: they only
 * click Connect Google Drive and choose their own account.
 */
export const builtInClientId = (
  import.meta.env.VITE_GOOGLE_CLIENT_ID || ""
).trim();
export const defaultSettings: Settings = {
  name: "",
  clientId: builtInClientId,
  recordingDestination: "drive",
  recordingQuality: defaultQuality,
  callQuality: defaultCallQuality,
  glass: true,
};
export function migrateSettings(
  saved: Partial<Settings> & { autoUpload?: boolean },
): Settings {
  const destination = saved.recordingDestination;
  return {
    name: saved.name ?? defaultSettings.name,
    // Settings saved before the owner built in an ID may hold "" or an old ID.
    clientId: builtInClientId || saved.clientId || "",
    recordingDestination:
      destination === "local" ||
      destination === "drive" ||
      destination === "both"
        ? destination
        : saved.autoUpload === false
          ? "local"
          : saved.autoUpload === true
            ? "both"
            : defaultSettings.recordingDestination,
    recordingQuality: normalizeQuality(saved.recordingQuality),
    callQuality: normalizeCallQuality(saved.callQuality),
    glass: saved.glass !== false,
  };
}
export function hasLocalRecording(record: Recording) {
  return record.localAvailable !== false;
}
export function readLocal<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem(`gather:${key}`) || "null") ?? fallback
    );
  } catch {
    return fallback;
  }
}
export function writeLocal(key: string, value: unknown) {
  localStorage.setItem(`gather:${key}`, JSON.stringify(value));
}
export function loadMeetings(): Meeting[] {
  return readLocal("meetings", []);
}
export function roomId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}
export function parseRoom(value: string): string | null {
  let id = value.trim();
  try {
    if (id.includes("://")) id = new URL(id).searchParams.get("room") || "";
  } catch {
    return null;
  }
  id = id.replaceAll("-", "").toLowerCase();
  return /^[a-f0-9]{32}$/.test(id) ? id : null;
}
export function meetingLink(id: string) {
  return `${location.origin}/?room=${id}`;
}
export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export function formatBytes(bytes: number) {
  return bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : `${(bytes / 1e6).toFixed(1)} MB`;
}
export function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((x) => x[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "Y"
  );
}

let database: Promise<IDBDatabase> | undefined;
function db() {
  return (database ||= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("gather-recordings", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("recordings", { keyPath: "id" });
      request.result.createObjectStore("blobs");
      request.result.createObjectStore("chunks", { keyPath: ["id", "index"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  }));
}
async function transaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, set: (value: T) => void) => void,
): Promise<T> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () =>
      reject(tx.error || new Error("Local storage transaction cancelled."));
    run(tx, (value) => {
      result = value;
    });
  });
}
export function saveRecording(recording: Recording, blob?: Blob) {
  return transaction<void>(["recordings", "blobs"], "readwrite", (tx) => {
    tx.objectStore("recordings").put(recording);
    if (blob) tx.objectStore("blobs").put(blob, recording.id);
  });
}
// Commit the Drive confirmation and removal of a temporary local copy together.
// A failed transaction cannot discard the only recoverable recording.
export function finishDriveUpload(recording: Recording) {
  if (recording.status !== "saved" || !recording.driveId) {
    return Promise.reject(
      new Error(
        "Google Drive must confirm the file before removing a local copy.",
      ),
    );
  }
  const keepLocal = recording.destination !== "drive";
  return transaction<void>(
    ["recordings", "blobs", "chunks"],
    "readwrite",
    (tx) => {
      tx.objectStore("recordings").put({
        ...recording,
        localAvailable: keepLocal,
        error: undefined,
      });
      if (!keepLocal) {
        tx.objectStore("blobs").delete(recording.id);
        tx.objectStore("chunks").delete(
          IDBKeyRange.bound(
            [recording.id, 0],
            [recording.id, Number.MAX_SAFE_INTEGER],
          ),
        );
      }
    },
  );
}
export function listRecordings() {
  return transaction<Recording[]>(["recordings"], "readonly", (tx, set) => {
    tx.objectStore("recordings").getAll().onsuccess = (e) =>
      set(
        (e.target as IDBRequest).result.sort((a: Recording, b: Recording) =>
          b.createdAt.localeCompare(a.createdAt),
        ),
      );
  });
}
export function recordingBlob(id: string) {
  return transaction<Blob | undefined>(["blobs"], "readonly", (tx, set) => {
    tx.objectStore("blobs").get(id).onsuccess = (e) =>
      set((e.target as IDBRequest).result);
  });
}
export function saveChunk(id: string, index: number, blob: Blob) {
  return transaction<void>(["chunks"], "readwrite", (tx) => {
    tx.objectStore("chunks").put({ id, index, blob });
  });
}
export function clearChunks(id: string) {
  return transaction<void>(["chunks"], "readwrite", (tx) => {
    tx.objectStore("chunks").delete(
      IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
    );
  });
}
export async function deleteRecording(id: string) {
  await transaction<void>(
    ["recordings", "blobs", "chunks"],
    "readwrite",
    (tx) => {
      tx.objectStore("recordings").delete(id);
      tx.objectStore("blobs").delete(id);
      tx.objectStore("chunks").delete(
        IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]),
      );
    },
  );
}
export async function recoverRecordings() {
  const records = await listRecordings();
  for (const record of records) {
    if (record.status === "uploading")
      await saveRecording({
        ...record,
        status: "local",
        error: "Upload interrupted. Reconnect Drive and retry.",
      });
    if (record.status !== "recovering") continue;
    const parts = await transaction<{ blob: Blob; index: number }[]>(
      ["chunks"],
      "readonly",
      (tx, set) => {
        tx
          .objectStore("chunks")
          .getAll(
            IDBKeyRange.bound(
              [record.id, 0],
              [record.id, Number.MAX_SAFE_INTEGER],
            ),
          ).onsuccess = (e) => set((e.target as IDBRequest).result);
      },
    );
    if (parts.length) {
      const blob = new Blob(
        parts.sort((a, b) => a.index - b.index).map((x) => x.blob),
        { type: record.mimeType },
      );
      await saveRecording(
        {
          ...record,
          size: blob.size,
          status: "local",
          localAvailable: true,
          error:
            "Recovered after an interruption. The final seconds may be missing.",
        },
        blob,
      );
      await clearChunks(record.id);
    } else await deleteRecording(record.id);
  }
}
