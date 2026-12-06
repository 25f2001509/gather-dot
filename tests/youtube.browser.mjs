// Real-call check of YouTube live streaming. Needs ffmpeg and ffprobe
// installed, and the dev server on port 5173. Run: node tests/youtube.browser.mjs
// The relay sends to a local ffmpeg RTMP server standing in for YouTube,
// and the received stream is then inspected.
import { chromium, expect } from "@playwright/test";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

const RELAY = "http://127.0.0.1:18793";
const RELAY_KEY = "local-relay-test-key-0123456789";
const STREAM_KEY = "test-key-1234";
const RTMP = "rtmp://127.0.0.1:19351/live2";
const dir = await mkdtemp(joinPath(tmpdir(), "gather-youtube-"));
const received = joinPath(dir, "received.flv");
const children = [];
const errors = [];
const pass = (message) => console.log(`PASS ${message}`);

// Stand-in for YouTube: accept one RTMP stream and save it.
children.push(spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-listen", "1", "-i", `${RTMP}/${STREAM_KEY}`, "-c", "copy", received], { stdio: "ignore" }));
children.push(spawn(process.execPath, ["cloud/stream-relay.mjs"], {
  env: { ...process.env, RELAY_API_KEY: RELAY_KEY, RELAY_ALLOWED_ORIGINS: "http://127.0.0.1:5173", RELAY_TARGET_BASE: RTMP, PORT: "18793" },
  stdio: "ignore",
}));
await new Promise((resolve) => setTimeout(resolve, 1000));

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
async function join(name, url, host) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ["camera", "microphone"] });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
  await page.goto(url);
  if (host) await page.getByRole("button", { name: "New meeting", exact: true }).click();
  await page.getByLabel("Your name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Enable camera & microphone", exact: true }).click();
  await expect(page.locator(".lobby-preview video")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: host ? "Start meeting" : "Join meeting", exact: true }).click();
  return page;
}

try {
  const host = await join("Host", "http://127.0.0.1:5173", true);
  await expect(host.getByText("Ready for your guests", { exact: false })).toBeVisible({ timeout: 30000 });
  const cohost = await join("Cohost", host.url(), false);
  await expect(cohost.locator(".participant-tile")).toHaveCount(2, { timeout: 30000 });
  await host.getByRole("button", { name: "Show participants", exact: true }).click();
  await host.locator(".people-list > div", { hasText: "Cohost" }).getByRole("button", { name: "Make co-host" }).click();

  // The host goes live from Host controls.
  await host.getByRole("button", { name: "Host controls", exact: true }).click();
  await host.getByRole("button", { name: "Go live on YouTube" }).click();
  await host.getByLabel("YouTube stream key").fill(STREAM_KEY);
  await host.getByLabel("Stream relay address").fill(RELAY);
  await host.getByLabel("Relay access key").fill(RELAY_KEY);
  await host.getByRole("dialog").getByRole("button", { name: "Go live", exact: true }).click();
  await expect(host.locator(".live-banner")).toContainText("You are streaming this meeting to YouTube", { timeout: 20000 });
  await expect(cohost.locator(".live-banner")).toContainText("Host is streaming this meeting to YouTube");
  pass("the host goes live; everyone sees the LIVE notice");

  // One stream per meeting: the co-host can't start a second one, nor can the relay be asked directly.
  await cohost.getByRole("button", { name: "Host controls", exact: true }).click();
  await expect(cohost.getByRole("button", { name: "Go live on YouTube" })).toBeDisabled();
  const meetingId = new URL(host.url()).searchParams.get("room");
  const second = await fetch(`${RELAY}/streams`, {
    method: "POST",
    headers: { Authorization: `Bearer ${RELAY_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meetingId, streamKey: "another-key-5678", width: 1280, height: 720, frameRate: 30, videoBitrate: 2500000, audioBitrate: 128000 }),
  });
  if (second.status !== 409) throw new Error(`Expected the relay to refuse a second stream, got ${second.status}.`);
  pass("one stream per meeting: the co-host's Go live is disabled and the relay refuses a second stream");

  // Chat and reactions during the stream stay in the call.
  await cohost.getByRole("button", { name: "Send a reaction" }).click();
  await cohost.getByRole("button", { name: "Celebrate", exact: true }).click();
  await expect(host.locator(".floating-reaction")).toContainText("🎉");
  await host.waitForTimeout(8000);
  await host.locator(".live-banner").getByRole("button", { name: "Stop streaming" }).click();
  await expect(cohost.locator(".live-banner")).toHaveCount(0, { timeout: 15000 });
  pass("the host stops streaming; the notice goes away for everyone");

  await new Promise((resolve) => setTimeout(resolve, 2500));
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate:format=duration", "-of", "json", received]).toString());
  const video = probe.streams.find((s) => s.codec_type === "video");
  const audio = probe.streams.find((s) => s.codec_type === "audio");
  const seconds = Number(probe.format.duration);
  console.log("received by the YouTube stand-in:", JSON.stringify({ video, audio, seconds }));
  if (video?.codec_name !== "h264" || video.width !== 1280 || video.height !== 720) throw new Error("Expected 1280×720 H.264 video.");
  if (audio?.codec_name !== "aac") throw new Error("Expected AAC audio.");
  if (!(seconds >= 6)) throw new Error(`Expected at least 6 seconds of stream, got ${seconds}.`);
  pass(`YouTube's end received ${seconds.toFixed(1)} s of 1280×720 H.264 video with AAC audio`);

  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({ result: "PASS", pageErrors: errors }));
} finally {
  await browser.close();
  children.forEach((child) => child.kill());
  await rm(dir, { recursive: true, force: true });
}
