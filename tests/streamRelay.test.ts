import { describe, expect, it } from "vitest";
import {
  YOUTUBE_RTMPS,
  explainFailure,
  ffmpegArgs,
  parseStreamRequest,
  streamTarget,
  validStreamKey,
} from "../cloud/stream-target.mjs";
import { cleanRelayEndpoint } from "../src/lib/youtube";

const request = {
  meetingId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  streamKey: "abcd-efgh-ijkl-mnop-qrst",
  width: 1280,
  height: 720,
  frameRate: 30,
  videoBitrate: 2_500_000,
  audioBitrate: 128_000,
};

describe("YouTube stream target", () => {
  it("sends only to YouTube's secure ingest, with the stream key as the path", () => {
    expect(streamTarget("abcd-efgh-ijkl-mnop-qrst")).toBe(`${YOUTUBE_RTMPS}/abcd-efgh-ijkl-mnop-qrst`);
    expect(YOUTUBE_RTMPS.startsWith("rtmps://")).toBe(true);
  });

  it("rejects stream keys that could change the address", () => {
    for (const key of ["", "short", "a/b/c/d/e/f", "key?x=1&y=2", "../../etc", "a b c d e f g h", "x".repeat(65)])
      expect(validStreamKey(key)).toBe(false);
    expect(() => streamTarget("../../other")).toThrow();
  });
});

describe("stream requests from the browser", () => {
  it("accepts the sizes and rates the app records at", () => {
    expect(parseStreamRequest(request)).toEqual(request);
    expect(parseStreamRequest({ ...request, width: 3840, height: 2160, frameRate: 60 }).height).toBe(2160);
  });

  it("refuses anything else", () => {
    expect(() => parseStreamRequest({ ...request, width: 1000 })).toThrow(/resolution/);
    expect(() => parseStreamRequest({ ...request, frameRate: 25 })).toThrow(/frame rate/);
    expect(() => parseStreamRequest({ ...request, videoBitrate: 1 })).toThrow(/bitrate/);
    expect(() => parseStreamRequest({ ...request, meetingId: "x" })).toThrow(/meeting/);
    expect(() => parseStreamRequest({ ...request, streamKey: "bad key!" })).toThrow(/stream key/);
  });
});

describe("encoder settings", () => {
  it("converts to H.264 and AAC in FLV, with keyframes every two seconds", () => {
    const args = ffmpegArgs(request, "rtmp://example/live2/key");
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("-c:v")).toBe("libx264");
    expect(value("-c:a")).toBe("aac");
    expect(value("-f")).toBe("matroska"); // the input from the browser
    expect(args.at(-3)).toBe("-f");
    expect(args.at(-2)).toBe("flv");
    expect(args.at(-1)).toBe("rtmp://example/live2/key");
    expect(value("-g")).toBe("60");
    expect(value("-b:v")).toBe("2500000");
    expect(value("-vf")).toContain("scale=1280:720");
  });

  it("explains a refused stream in plain words", () => {
    expect(explainFailure("rtmps://...: Input/output error")).toMatch(/YouTube refused/);
    expect(explainFailure("")).toMatch(/stopped/);
  });
});

describe("relay address", () => {
  it("requires HTTPS except on this computer", () => {
    expect(cleanRelayEndpoint("https://relay.example.com/")).toBe("https://relay.example.com");
    expect(cleanRelayEndpoint("http://127.0.0.1:8792")).toBe("http://127.0.0.1:8792");
    expect(() => cleanRelayEndpoint("http://relay.example.com")).toThrow();
    expect(() => cleanRelayEndpoint("https://user:pass@relay.example.com")).toThrow();
  });
});
