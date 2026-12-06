// Real-call check of send and receive quality. Start the dev server on port
// 5173, then run: node tests/quality.browser.mjs
// Three people join with synthetic cameras. The script changes quality in the
// UI and measures what actually flows over each WebRTC connection.
import { chromium, expect } from "@playwright/test";

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
const errors = [];

// Keep every RTCPeerConnection so the script can read real transport stats.
const trackConnections = () => {
  const Native = window.RTCPeerConnection;
  window.__connections = [];
  window.RTCPeerConnection = class extends Native {
    constructor(...args) {
      super(...args);
      window.__connections.push(this);
    }
  };
};

async function join(name, url, host) {
  const context = await browser.newContext({
    viewport: { width: 1400, height: 950 },
    permissions: ["camera", "microphone"],
  });
  await context.addInitScript(trackConnections);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
  await page.goto(url);
  if (host)
    await page.getByRole("button", { name: "New meeting", exact: true }).click();
  await page.getByLabel("Your name", { exact: true }).fill(name);
  await page
    .getByRole("button", { name: "Enable camera & microphone", exact: true })
    .click();
  await expect(page.locator(".lobby-preview video")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: host ? "Start meeting" : "Join meeting", exact: true })
    .click();
  return page;
}

/** Inbound and outbound RTP streams with heights and bitrates over a window. */
const measure = (page, ms = 3000) =>
  page.evaluate(async (ms) => {
    const snapshot = async () => {
      const out = [];
      for (const connection of window.__connections) {
        if (connection.connectionState === "closed") continue;
        (await connection.getStats()).forEach((s) => {
          if (s.type === "inbound-rtp" || s.type === "outbound-rtp")
            out.push({
              key: s.id,
              direction: s.type === "inbound-rtp" ? "in" : "out",
              kind: s.kind,
              bytes: s.bytesReceived ?? s.bytesSent ?? 0,
              height: s.frameHeight,
            });
        });
      }
      return out;
    };
    const before = new Map((await snapshot()).map((s) => [s.key, s.bytes]));
    await new Promise((resolve) => setTimeout(resolve, ms));
    return (await snapshot()).map((s) => ({
      direction: s.direction,
      kind: s.kind,
      height: s.height,
      kbps: Math.round(((s.bytes - (before.get(s.key) ?? s.bytes)) * 8) / ms),
    }));
  }, ms);

const streams = async (page, direction, kind) =>
  (await measure(page)).filter((s) => s.direction === direction && s.kind === kind);

const pass = (message) => console.log(`PASS ${message}`);

try {
  const host = await join("Host tester", "http://127.0.0.1:5173", true);
  await expect(host.getByText("Ready for your guests", { exact: false })).toBeVisible({
    timeout: 30000,
  });
  const link = host.url();
  const guest = await join("Guest one", link, false);
  const second = await join("Guest two", link, false);
  for (const page of [host, guest, second])
    await expect(page.locator(".participant-tile")).toHaveCount(3, { timeout: 30000 });
  await expect
    .poll(async () => (await streams(guest, "in", "video")).filter((s) => s.height >= 540).length, {
      timeout: 30000,
    })
    .toBe(2);
  pass("three people connected and receiving HD video by default");

  // 1. A guest asks the host for data saver: the host sends that guest less.
  await guest.getByRole("button", { name: "Call quality", exact: true }).click();
  const fromHost = guest.getByRole("group", { name: "Quality you receive from Host tester" });
  await fromHost.getByLabel("Video", { exact: true }).selectOption("saver");
  await fromHost.getByLabel("Audio", { exact: true }).selectOption("saver");
  await expect
    .poll(async () => {
      const incoming = await streams(guest, "in", "video");
      return incoming.some((s) => s.height && s.height <= 360) && incoming.some((s) => s.height >= 540);
    }, { timeout: 30000 })
    .toBe(true);
  await expect(guest.locator(".receive-person", { hasText: "Host tester" })).toContainText(
    /Receiving: (180|240|270|360)p/,
    { timeout: 15000 },
  );
  pass("guest's data saver lowers only the host's video to that guest (≤360p)");
  await expect
    .poll(async () => {
      const audio = await streams(guest, "in", "audio");
      return audio.filter((s) => s.kbps > 0 && s.kbps <= 24).length;
    }, { timeout: 30000 })
    .toBeGreaterThanOrEqual(1);
  pass("guest's audio data saver lowers the host's audio to that guest (≤24 kbps)");

  // 2. Turning someone's video off stops that video arriving at all.
  await fromHost.getByLabel("Video", { exact: true }).selectOption("off");
  await expect
    .poll(async () => (await streams(guest, "in", "video")).filter((s) => s.kbps < 15).length, {
      timeout: 30000,
    })
    .toBeGreaterThanOrEqual(1);
  pass("turning a person's video off stops it arriving (under 15 kbps)");
  await fromHost.getByLabel("Video", { exact: true }).selectOption("best");
  await fromHost.getByLabel("Audio", { exact: true }).selectOption("standard");

  // 3. Guest-to-guest requests travel through the host.
  await second.getByRole("button", { name: "Call quality", exact: true }).click();
  await second
    .getByRole("group", { name: "Quality you receive from Guest one" })
    .getByLabel("Video", { exact: true })
    .selectOption("480p");
  await expect
    .poll(async () => {
      const incoming = await streams(second, "in", "video");
      return incoming.some((s) => s.height && s.height <= 480) && incoming.some((s) => s.height >= 540);
    }, { timeout: 30000 })
    .toBe(true);
  pass("a guest's request to another guest is relayed by the host (≤480p)");

  // 4. What you send caps everyone: the host chooses 360p at 15 fps.
  await host.getByRole("button", { name: "Call quality", exact: true }).click();
  const hostSend = host.getByRole("group", { name: "What you send to others" });
  await hostSend.getByLabel("Resolution", { exact: true }).selectOption("360p");
  await hostSend.getByLabel("Frame rate", { exact: true }).selectOption("15");
  await expect
    .poll(async () => {
      const out = await streams(host, "out", "video");
      return out.length >= 2 && out.every((s) => !s.height || s.height <= 360);
    }, { timeout: 30000 })
    .toBe(true);
  pass("the host's send setting caps the video sent to everyone (≤360p)");

  // 5. Higher send audio raises the audio bitrate above the 32 kbps default.
  await hostSend.getByLabel("Resolution", { exact: true }).selectOption("720p");
  await hostSend.getByLabel("Frame rate", { exact: true }).selectOption("30");
  await hostSend.getByLabel("Audio", { exact: true }).selectOption("best");
  const audioPeak = { kbps: 0 };
  await expect
    .poll(async () => {
      const out = await streams(host, "out", "audio");
      audioPeak.kbps = Math.max(audioPeak.kbps, ...out.map((s) => s.kbps));
      return audioPeak.kbps;
    }, { timeout: 30000 })
    .toBeGreaterThan(48);
  pass(`best send audio raises the host's audio to ${audioPeak.kbps} kbps`);

  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({ result: "PASS", pageErrors: errors }));
} finally {
  await browser.close();
}
