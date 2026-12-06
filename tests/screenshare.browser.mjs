// Real-call check of screen sharing in recordings. Start the dev server on
// port 5173, then run: node tests/screenshare.browser.mjs
// Three people join with synthetic cameras and microphones. The host records
// while a guest shares a blue screen that plays a 3 kHz tone, then the host
// shares a magenta screen. A second guest stays muted. The saved file is then
// analysed frame by frame (the screen large and uncovered, with small tiles
// beside it for the presenter and the speaker) and its audio checked for the
// tone.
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

/** A synthetic shared screen in one solid colour, optionally with a tone. */
const fakeScreen = ({ color, tone }) => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d");
    const paint = () => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1280, 720);
    };
    paint();
    setInterval(paint, 50);
    const stream = canvas.captureStream(15);
    if (tone) {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      oscillator.frequency.value = tone;
      const gain = audio.createGain();
      gain.gain.value = 0.3;
      const out = audio.createMediaStreamDestination();
      oscillator.connect(gain).connect(out);
      oscillator.start();
      stream.addTrack(out.stream.getAudioTracks()[0]);
    }
    return stream;
  };
};

async function join(name, url, host) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    permissions: ["camera", "microphone"],
  });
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
const pass = (message) => console.log(`PASS ${message}`);

try {
  const host = await join("Host", "http://127.0.0.1:5173", true);
  await expect(host.getByText("Ready for your guests", { exact: false })).toBeVisible({
    timeout: 30000,
  });
  const presenter = await join("Presenter", host.url(), false);
  const quiet = await join("Quiet guest", host.url(), false);
  await expect
    .poll(
      () =>
        host
          .locator(".participant-tile video")
          .evaluateAll((v) => v.filter((x) => x.videoWidth > 0).length),
      { timeout: 30000 },
    )
    .toBe(3);
  await quiet.getByRole("button", { name: "Mute microphone", exact: true }).click();
  await presenter.evaluate(fakeScreen, { color: "#0000ff", tone: 3000 });
  await host.evaluate(fakeScreen, { color: "#ff00ff" });

  await host.getByRole("button", { name: "Record meeting", exact: true }).click();
  await host.getByRole("radio", { name: /Local only/ }).check();
  await host.getByRole("button", { name: "Start recording", exact: true }).click();
  await expect(host.locator(".recording-banner")).toBeVisible();
  await host.waitForTimeout(1500);

  await presenter.getByRole("button", { name: "Share screen", exact: true }).click();
  // Live views are each person's own choice; Sidebar is the default.
  const views = host.getByRole("radiogroup", { name: "Presentation view" });
  await expect(views.getByRole("radio", { name: "Sidebar" })).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() => host.locator(".stage-sidebar .stage-screen video").evaluate((v) => v.videoWidth), {
      timeout: 15000,
    })
    .toBeGreaterThan(0);
  await expect(host.locator(".stage-tiles .participant-tile:not(.tile-offstage)")).toHaveCount(3);
  pass("live Sidebar view: the screen on stage, all three cameras beside it");

  await views.getByRole("radio", { name: "Full screen" }).click();
  const onStage = host.locator(".stage-spotlight .stage-tiles .participant-tile:not(.tile-offstage)");
  await expect(onStage.filter({ hasText: "Presenter" })).toHaveCount(1);
  await expect(onStage.filter({ hasText: "Host" })).toHaveCount(1, { timeout: 10000 });
  await expect(
    host.locator(".stage-spotlight .participant-tile.tile-offstage").filter({ hasText: "Quiet guest" }),
  ).toHaveCount(1);
  pass("live Full screen view: presenter and the person speaking over the screen; muted guest hidden");

  await views.getByRole("radio", { name: "Tiles" }).click();
  const presenterTile = host.locator(".video-grid .participant-tile").filter({ hasText: "Presenter" });
  await expect(presenterTile).toHaveClass(/sharing/);
  await expect
    .poll(() => presenterTile.locator("video.tile-screen").evaluate((v) => v.videoWidth), {
      timeout: 15000,
    })
    .toBeGreaterThan(0);
  await expect(presenterTile.locator("video.tile-pip")).toHaveCount(1);
  pass("live Tiles view: the presenter's tile shows the screen with their camera in a corner");
  if ((await host.evaluate(() => localStorage.getItem("gather:callLayout"))) !== '"tiles"')
    throw new Error("The chosen view was not remembered.");
  pass("the chosen view is remembered on this device");
  await views.getByRole("radio", { name: "Sidebar" }).click();
  await host.waitForTimeout(2000);
  await presenter.getByRole("button", { name: "Stop sharing", exact: true }).click();
  await host.waitForTimeout(1000);
  await host.getByRole("button", { name: "Share screen", exact: true }).click();
  await host.waitForTimeout(4000);
  await host.getByRole("button", { name: "Stop sharing", exact: true }).click();
  await host.waitForTimeout(1500);
  await host.getByRole("button", { name: "Stop recording", exact: true }).last().click();
  await expect(host.getByRole("status")).toContainText("Recording saved on this device", {
    timeout: 20000,
  });

  const result = await host.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const q = indexedDB.open("gather-recordings", 1);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const get = (store, key) =>
      new Promise((res, rej) => {
        const q = db.transaction(store).objectStore(store)[key === undefined ? "getAll" : "get"](key);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    const record = (await get("recordings")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const blob = await get("blobs", record.id);

    // Video: share of blue/magenta pixels, and how many camera tiles sit in
    // the column beside the screen (counted down that column's centre line).
    const video = document.createElement("video");
    video.muted = true;
    video.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01";
    document.body.appendChild(video);
    video.src = URL.createObjectURL(blob);
    await new Promise((r) => (video.onloadeddata = r));
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const stripX = Math.round(((1280 - 16 - 120) / 1280) * 640);
    const frames = [];
    await video.play();
    const timer = setInterval(() => {
      ctx.drawImage(video, 0, 0, 640, 360);
      const d = ctx.getImageData(0, 0, 640, 360).data;
      let blue = 0,
        magenta = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (b > 180 && r < 70 && g < 70) blue++;
        if (r > 180 && b > 180 && g < 70) magenta++;
      }
      // The synthetic cameras are green; count green runs down the tile column.
      let tiles = 0, run = 0;
      for (let y = 0; y < 360; y++) {
        const i = (y * 640 + stripX) * 4;
        const green = d[i + 1] > 100 && d[i + 1] > d[i] + 40 && d[i + 1] > d[i + 2] + 40;
        run = green ? run + 1 : 0;
        if (run === 15) tiles++;
      }
      const n = d.length / 4;
      frames.push({
        t: +video.currentTime.toFixed(1),
        blue: Math.round((blue / n) * 100),
        magenta: Math.round((magenta / n) * 100),
        tiles,
      });
    }, 250);
    await new Promise((r) => (video.onended = r));
    clearInterval(timer);

    // Audio: strength of the 3 kHz tone in each half second (Goertzel).
    const audio = await new AudioContext().decodeAudioData(await blob.arrayBuffer());
    const pcm = audio.getChannelData(0),
      rate = audio.sampleRate,
      size = Math.floor(rate / 2);
    const coefficient = 2 * Math.cos((2 * Math.PI * 3000) / rate);
    const tone = [];
    for (let start = 0; start + size <= pcm.length; start += size) {
      let s1 = 0, s2 = 0;
      for (let i = start; i < start + size; i++) {
        const s = pcm[i] + coefficient * s1 - s2;
        s2 = s1;
        s1 = s;
      }
      tone.push({ t: start / rate, power: (s1 * s1 + s2 * s2 - coefficient * s1 * s2) / size });
    }
    return { frames, tone };
  });

  const blueFrames = result.frames.filter((f) => f.blue >= 50);
  const magentaFrames = result.frames.filter((f) => f.magenta >= 50);
  console.log(
    "frames (t, blue %, magenta %, tiles beside screen):",
    result.frames.map((f) => `${f.t}:${f.blue}/${f.magenta}/${f.tiles}`).join(" "),
  );
  if (blueFrames.length < 8) throw new Error("The guest's shared screen did not fill the recording.");
  if (magentaFrames.length < 6) throw new Error("The host's own shared screen did not fill the recording.");
  pass(`a shared screen fills ${Math.max(...result.frames.map((f) => Math.max(f.blue, f.magenta)))}% of the frame, uncovered`);

  const stripCounts = [...blueFrames, ...magentaFrames].slice(2).map((f) => f.tiles);
  const most = (list) => list.sort((a, b) => list.filter((x) => x === b).length - list.filter((x) => x === a).length)[0];
  const typical = most([...stripCounts]);
  console.log("camera tiles beside the screen while presenting:", typical);
  if (typical !== 2)
    throw new Error(`Expected the presenter plus the one unmuted speaker (2 tiles), saw ${typical}.`);
  pass("beside the screen: the presenter and the person speaking; the muted guest is left out");

  const last = result.frames.slice(-3);
  if (last.some((f) => f.blue || f.magenta)) throw new Error("The layout did not return to the grid.");
  pass("the recording returns to the normal grid when sharing stops");

  const sorted = [...result.tone].sort((a, b) => a.power - b.power);
  const quietLevel = sorted[Math.floor(sorted.length / 4)].power || 1e-12;
  const loud = result.tone.filter((w) => w.power > quietLevel * 50);
  console.log(
    "3 kHz tone power by half second:",
    result.tone.map((w) => `${w.t}:${(w.power / quietLevel).toFixed(0)}x`).join(" "),
  );
  if (loud.length < 6) throw new Error("The shared tab's tone is not in the recording.");
  pass(`the shared tab's audio is in the recording (${loud.length} half-seconds with the tone)`);

  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({ result: "PASS", pageErrors: errors }));
} finally {
  await browser.close();
}
