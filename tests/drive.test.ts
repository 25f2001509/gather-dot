import "fake-indexeddb/auto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { DriveClient, receivedOffset, uploadChunks } from "../src/lib/drive";
import { listRecordings, saveRecording } from "../src/lib/storage";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("resumable Drive upload", () => {
  it("uses the acknowledged byte range rather than assuming an entire chunk arrived", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 308,
          headers: { Range: "bytes=0-262143" },
        }),
      )
      .mockResolvedValueOnce(json({ id: "file-id" }));
    vi.stubGlobal("fetch", fetcher);
    const progress = vi.fn();
    const blob = new Blob([new Uint8Array(600000)], { type: "video/webm" });
    await expect(
      uploadChunks(
        "https://upload.example/session",
        blob,
        "test-token",
        progress,
      ),
    ).resolves.toMatchObject({ id: "file-id" });
    expect(fetcher.mock.calls[1][1].headers["Content-Range"]).toBe(
      "bytes 262144-599999/600000",
    );
    expect(progress).toHaveBeenLastCalledWith(100);
  });
  it("queries upload status before resuming and accepts a previously completed upload", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: "already-saved" }));
    vi.stubGlobal("fetch", fetcher);
    await expect(
      uploadChunks(
        "https://upload.example/session",
        new Blob(["video"]),
        "test-token",
        () => {},
        true,
      ),
    ).resolves.toMatchObject({ id: "already-saved" });
    expect(fetcher.mock.calls[0][1].headers["Content-Range"]).toBe("bytes */5");
    expect(fetcher.mock.calls[0][1].body).toBeUndefined();
  });
  it("requires reconnection on an expired token without reporting success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const progress = vi.fn();
    await expect(
      uploadChunks(
        "https://upload.example/session",
        new Blob(["video"]),
        "expired",
        progress,
      ),
    ).rejects.toThrow("Reconnect Drive");
    expect(progress).not.toHaveBeenCalled();
  });
  it("probes after a lost response and resumes from the server position", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Network disconnected"))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 308,
          headers: { Range: "bytes=0-262143" },
        }),
      )
      .mockResolvedValueOnce(json({ id: "recovered" }));
    vi.stubGlobal("fetch", fetcher);
    const task = uploadChunks(
      "https://upload.example/session",
      new Blob([new Uint8Array(600000)]),
      "token",
      () => {},
    );
    await vi.runAllTimersAsync();
    await expect(task).resolves.toMatchObject({ id: "recovered" });
    expect(fetcher.mock.calls[1][1].headers["Content-Range"]).toBe(
      "bytes */600000",
    );
    expect(fetcher.mock.calls[2][1].headers["Content-Range"]).toBe(
      "bytes 262144-599999/600000",
    );
  });
  it("rejects impossible server acknowledgements", () => {
    expect(() =>
      receivedOffset(
        new Response(null, { headers: { Range: "bytes=0-999" } }),
        50,
      ),
    ).toThrow("invalid upload position");
  });
  it("reuses a reserved file ID and avoids duplicate uploads after a lost final response", async () => {
    vi.stubGlobal("window", {
      google: {
        accounts: {
          oauth2: {
            initTokenClient: (options: any) => ({
              requestAccessToken: () =>
                options.callback({ access_token: "token", expires_in: 3600 }),
            }),
            hasGrantedAllScopes: () => true,
          },
        },
      },
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          user: { displayName: "Test user", emailAddress: "test@example.com" },
        }),
      )
      .mockResolvedValueOnce(
        json({
          id: "reserved-file-id",
          size: "5",
          webViewLink: "https://drive.google.com/file/d/reserved-file-id/view",
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    const client = new DriveClient();
    await client.connect("test.apps.googleusercontent.com");
    const record = {
      id: "retry-record",
      meetingId: "room",
      title: "Retry safely",
      createdAt: new Date().toISOString(),
      duration: 1,
      size: 5,
      mimeType: "video/webm",
      status: "local" as const,
      driveId: "reserved-file-id",
    };
    await saveRecording(record, new Blob(["video"]));
    await expect(
      client.upload(record, new Blob(["video"]), () => {}),
    ).resolves.toMatchObject({ id: "reserved-file-id" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain("/files/reserved-file-id");
    expect(
      (await listRecordings()).find((r) => r.id === "retry-record")?.driveId,
    ).toBe("reserved-file-id");
  });
});
