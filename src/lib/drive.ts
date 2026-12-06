import type { Recording } from "../types";
import { saveRecording } from "./storage";

const API = "https://www.googleapis.com/drive/v3";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
interface TokenResponse {
  access_token: string;
  expires_in: number;
  error?: string;
  scope?: string;
}
declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (options: {
            client_id: string;
            scope: string;
            callback: (response: TokenResponse) => void;
            error_callback: (error: { type: string }) => void;
          }) => { requestAccessToken: (options: { prompt: string }) => void };
          hasGrantedAllScopes: (
            response: TokenResponse,
            ...scopes: string[]
          ) => boolean;
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}
let scriptPromise: Promise<void> | undefined;
export function loadGoogle() {
  return (scriptPromise ||= new Promise<void>((resolve, reject) => {
    if (window.google) return resolve();
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = undefined;
      script.remove();
      reject(
        new Error(
          "Google sign-in could not load. Check your connection and try again.",
        ),
      );
    };
    document.head.append(script);
  }));
}
class DriveRequestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
async function checked(response: Response) {
  if (response.ok) return response;
  if (response.status === 401)
    throw new DriveRequestError(
      "Your Google session expired. Reconnect Drive, then retry this upload.",
      response.status,
    );
  const data = await response.json().catch(() => null);
  throw new DriveRequestError(
    data?.error?.message ||
      `Google Drive request failed (${response.status}). Your recording is still on this device.`,
    response.status,
  );
}
export function receivedOffset(response: Response, size: number) {
  const range = response.headers.get("Range");
  if (!range) return 0;
  const match = /^bytes=0-(\d+)$/.exec(range);
  const offset = match ? Number(match[1]) + 1 : NaN;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size)
    throw new Error(
      "Google Drive returned an invalid upload position. Retry the upload.",
    );
  return offset;
}
export async function uploadChunks(
  session: string,
  blob: Blob,
  token: string,
  progress: (n: number) => void,
  resume = false,
): Promise<{ id: string; webViewLink?: string }> {
  let offset = 0;
  let failures = 0;
  let probe = resume;
  while (offset < blob.size) {
    try {
      const end = Math.min(offset + 8 * 1024 * 1024, blob.size);
      const response = await fetch(session, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": blob.type,
          "Content-Range": probe
            ? `bytes */${blob.size}`
            : `bytes ${offset}-${end - 1}/${blob.size}`,
        },
        body: probe ? undefined : blob.slice(offset, end),
        signal: AbortSignal.timeout(120000),
      });
      if (response.ok) {
        progress(100);
        return response.json();
      }
      if (response.status >= 500 || response.status === 429)
        throw new TypeError("Temporary upload interruption.");
      if (response.status !== 308) await checked(response);
      const next = receivedOffset(response, blob.size);
      if (!probe && next <= offset)
        throw new TypeError("Upload did not advance.");
      if (next > offset) failures = 0;
      offset = next;
      probe = false;
      progress(Math.round((offset / blob.size) * 100));
    } catch (error) {
      if (
        !(error instanceof TypeError) &&
        !(
          error instanceof DOMException &&
          (error.name === "TimeoutError" || error.name === "AbortError")
        )
      )
        throw error;
      if (++failures > 3)
        throw new Error(
          "The upload was interrupted. Your recording is safe on this device; retry when you are connected.",
        );
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** failures));
      probe = true;
    }
  }
  throw new Error(
    "Google Drive has not confirmed the upload. Retry to check its status.",
  );
}
export class DriveClient {
  private token = "";
  private expires = 0;
  private folder = "";
  private sessions = new Map<string, string>();
  user: { displayName: string; emailAddress: string } | null = null;
  get connected() {
    return !!this.token && Date.now() < this.expires;
  }
  expire() {
    this.token = "";
    this.expires = 0;
    this.user = null;
  }
  get folderUrl() {
    return this.folder
      ? `https://drive.google.com/drive/folders/${this.folder}`
      : "https://drive.google.com";
  }
  async connect(clientId: string) {
    if (!clientId.endsWith(".apps.googleusercontent.com"))
      throw new Error("Add your Google OAuth client ID in Settings first.");
    await loadGoogle();
    const token = await new Promise<TokenResponse>((resolve, reject) => {
      window
        .google!.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          callback: (response) =>
            response.error
              ? reject(new Error(`Google sign-in: ${response.error}`))
              : resolve(response),
          error_callback: (error) =>
            reject(
              new Error(
                error.type === "popup_closed"
                  ? "Google sign-in was closed."
                  : "Allow the Google sign-in popup and try again.",
              ),
            ),
        })
        .requestAccessToken({ prompt: "select_account" });
    });
    if (!window.google!.accounts.oauth2.hasGrantedAllScopes(token, SCOPE))
      throw new Error(
        "Allow access to files created by Gather to save recordings.",
      );
    this.token = token.access_token;
    this.expires = Date.now() + (Number(token.expires_in) - 60) * 1000;
    this.folder = "";
    this.sessions.clear();
    try {
      const about = await (
        await checked(
          await fetch(`${API}/about?fields=user`, { headers: this.headers() }),
        )
      ).json();
      this.user = about.user;
      return this.user;
    } catch (error) {
      this.token = "";
      this.expires = 0;
      this.user = null;
      throw error;
    }
  }
  disconnect() {
    if (this.token) window.google?.accounts.oauth2.revoke(this.token, () => {});
    this.token = "";
    this.expires = 0;
    this.folder = "";
    this.user = null;
    this.sessions.clear();
  }
  private headers() {
    if (!this.connected)
      throw new Error("Connect Google Drive to save this recording.");
    return { Authorization: `Bearer ${this.token}` };
  }
  private async ensureFolder() {
    if (this.folder) return this.folder;
    const query =
      "mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='gatherRecordings' and value='v1' }";
    const data = await (
      await checked(
        await fetch(
          `${API}/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1`,
          { headers: this.headers() },
        ),
      )
    ).json();
    if (data.files?.length) return (this.folder = data.files[0].id);
    const folder = await (
      await checked(
        await fetch(`${API}/files?fields=id`, {
          method: "POST",
          headers: { ...this.headers(), "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Gather Recordings",
            mimeType: "application/vnd.google-apps.folder",
            appProperties: { gatherRecordings: "v1" },
          }),
        }),
      )
    ).json();
    return (this.folder = folder.id);
  }
  async upload(record: Recording, blob: Blob, progress: (n: number) => void) {
    this.headers();
    if (!blob.size)
      throw new Error("This recording is empty and cannot be uploaded.");
    if (record.driveAccount && record.driveAccount !== this.user?.emailAddress)
      throw new Error(
        `Reconnect Google Drive as ${record.driveAccount} to resume this recording’s upload.`,
      );
    // Pre-generated IDs make retries idempotent, including after a page reload.
    if (record.driveId) {
      const existing = await fetch(
        `${API}/files/${encodeURIComponent(record.driveId)}?fields=id,webViewLink,size`,
        { headers: this.headers() },
      );
      if (existing.ok) {
        const file = await existing.json();
        if (Number(file.size) === blob.size) {
          progress(100);
          return file;
        }
      } else if (existing.status !== 404) await checked(existing);
    } else {
      const data = await (
        await checked(
          await fetch(
            `${API}/files/generateIds?count=1&space=drive&type=files`,
            { headers: this.headers() },
          ),
        )
      ).json();
      record.driveId = data.ids[0];
      record.driveAccount = this.user?.emailAddress;
      await saveRecording(record);
    }
    let session = this.sessions.get(record.id);
    const resume = !!session;
    if (!session) {
      const folder = await this.ensureFolder();
      const extension = blob.type.includes("mp4") ? "mp4" : "webm";
      const response = await checked(
        await fetch(
          "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink",
          {
            method: "POST",
            headers: {
              ...this.headers(),
              "Content-Type": "application/json",
              "X-Upload-Content-Type": blob.type,
              "X-Upload-Content-Length": String(blob.size),
            },
            body: JSON.stringify({
              id: record.driveId,
              name: `${record.title.replace(/[\\/:*?"<>|]/g, "-")} — ${record.createdAt.slice(0, 16).replace("T", " ")}.${extension}`,
              mimeType: blob.type,
              parents: [folder],
              description: "Recorded with Gather",
            }),
          },
        ),
      );
      session = response.headers.get("Location") || undefined;
      if (!session)
        throw new Error(
          "Google Drive did not return an upload session. Your recording is saved locally.",
        );
      this.sessions.set(record.id, session);
    }
    try {
      const result = await uploadChunks(
        session,
        blob,
        this.token,
        progress,
        resume,
      );
      this.sessions.delete(record.id);
      return result;
    } catch (error) {
      if (
        error instanceof DriveRequestError &&
        error.status >= 400 &&
        error.status < 500
      )
        this.sessions.delete(record.id);
      throw error;
    }
  }
}
export const drive = new DriveClient();
