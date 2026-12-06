import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import {
  deleteRecording,
  listRecordings,
  parseRoom,
  recordingBlob,
  recoverRecordings,
  saveChunk,
  saveRecording,
  finishDriveUpload,
  migrateSettings,
  hasLocalRecording,
} from "../src/lib/storage";
import type { Recording } from "../src/types";
const record = (id: string): Recording => ({
  id,
  meetingId: "test-meeting",
  title: "Test recording",
  createdAt: new Date().toISOString(),
  duration: 4,
  size: 10,
  mimeType: "video/webm",
  status: "local",
});
describe("recording recovery", () => {
  it("preserves local video and metadata across separate reads", async () => {
    const value = record("saved-local");
    const blob = new Blob(["recorded audio and video"], { type: "video/webm" });
    await saveRecording(value, blob);
    expect((await listRecordings()).find((r) => r.id === value.id)?.title).toBe(
      "Test recording",
    );
    expect(await (await recordingBlob(value.id))?.text()).toBe(
      "recorded audio and video",
    );
  });
  it("recovers ordered chunks after an interrupted recording", async () => {
    const value = { ...record("interrupted"), status: "recovering" as const };
    await saveRecording(value);
    await saveChunk(value.id, 1, new Blob(["second"]));
    await saveChunk(value.id, 0, new Blob(["first"]));
    await recoverRecordings();
    expect(await (await recordingBlob(value.id))?.text()).toBe("firstsecond");
    expect(
      (await listRecordings()).find((r) => r.id === value.id)?.status,
    ).toBe("local");
  });
  it("makes an interrupted upload retryable without discarding its Drive file ID", async () => {
    await saveRecording({
      ...record("uploading"),
      status: "uploading",
      driveId: "reserved-drive-file",
    });
    await recoverRecordings();
    expect(
      (await listRecordings()).find((r) => r.id === "uploading"),
    ).toMatchObject({ status: "local", driveId: "reserved-drive-file" });
  });
  it("removes a deleted local recording and its blob", async () => {
    const value = record("delete-me");
    await saveRecording(value, new Blob(["private recording"]));
    await deleteRecording(value.id);
    expect(await recordingBlob(value.id)).toBeUndefined();
    expect(
      (await listRecordings()).find((r) => r.id === value.id),
    ).toBeUndefined();
  });
});
describe("meeting link validation", () => {
  it("accepts generated links and full codes, rejects unrelated URLs and malformed input", () => {
    const id = "a".repeat(32);
    expect(parseRoom(`https://example.com/?room=${id}`)).toBe(id);
    expect(parseRoom(id)).toBe(id);
    expect(parseRoom("https://example.com/")).toBeNull();
    expect(parseRoom("<script>alert(1)</script>")).toBeNull();
    expect(parseRoom("abc")).toBeNull();
  });
});

describe("recording destinations", () => {
  it("removes Drive-only media only after confirmed upload, retaining the library link", async () => {
    const value = { ...record("drive-only"), destination: "drive" as const };
    await saveRecording(value, new Blob(["video"]));
    await saveChunk(value.id, 0, new Blob(["checkpoint"]));
    await expect(finishDriveUpload(value)).rejects.toThrow("confirm");
    expect(await (await recordingBlob(value.id))?.text()).toBe("video");
    await finishDriveUpload({
      ...value,
      status: "saved",
      driveId: "google-file",
      driveUrl: "https://drive.google.com/file/d/google-file/view",
    });
    expect(await recordingBlob(value.id)).toBeUndefined();
    const saved = (await listRecordings()).find((r) => r.id === value.id)!;
    expect(saved).toMatchObject({
      status: "saved",
      destination: "drive",
      localAvailable: false,
      driveId: "google-file",
    });
    expect(hasLocalRecording(saved)).toBe(false);
    // Even recovery cannot resurrect deleted checkpoints after a confirmed upload.
    await saveRecording({ ...saved, status: "recovering" });
    await recoverRecordings();
    expect(await recordingBlob(value.id)).toBeUndefined();
  });
  it("keeps the full local video when Both is selected", async () => {
    const value = { ...record("both-places"), destination: "both" as const };
    await saveRecording(value, new Blob(["keep this video"]));
    await finishDriveUpload({
      ...value,
      status: "saved",
      driveId: "both-drive-file",
    });
    expect(await (await recordingBlob(value.id))?.text()).toBe(
      "keep this video",
    );
    expect(
      (await listRecordings()).find((r) => r.id === value.id),
    ).toMatchObject({ localAvailable: true, status: "saved" });
  });
  it("keeps a Drive-only recovery copy and destination after an interrupted upload", async () => {
    const value = {
      ...record("drive-interrupted"),
      destination: "drive" as const,
      status: "uploading" as const,
    };
    await saveRecording(value, new Blob(["retry this video"]));
    await recoverRecordings();
    expect(await (await recordingBlob(value.id))?.text()).toBe(
      "retry this video",
    );
    expect(
      (await listRecordings()).find((r) => r.id === value.id),
    ).toMatchObject({ status: "local", destination: "drive" });
  });
  it("migrates prior preferences without turning a local-only preference into an upload", () => {
    expect(migrateSettings({ autoUpload: false }).recordingDestination).toBe(
      "local",
    );
    expect(migrateSettings({ autoUpload: true }).recordingDestination).toBe(
      "both",
    );
    expect(
      migrateSettings({ recordingDestination: "drive", autoUpload: false })
        .recordingDestination,
    ).toBe("drive");
    expect(migrateSettings({}).recordingDestination).toBe("drive");
  });
});
