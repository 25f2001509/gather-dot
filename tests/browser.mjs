import { chromium, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
await mkdir("/tmp/gather-qa", { recursive: true });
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
const contexts = [];
try {
  const hostContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ["camera", "microphone"],
    timezoneId: "Asia/Kolkata",
  });
  contexts.push(hostContext);
  const host = await hostContext.newPage();
  host.on("pageerror", (error) => errors.push(error.message));
  await host.goto("http://127.0.0.1:5173");
  await host
    .getByRole("button", { name: "Schedule a meeting", exact: true })
    .click();
  await host
    .getByLabel("Meeting name", { exact: true })
    .fill("Project catch-up");
  await host
    .getByRole("dialog")
    .getByRole("button", { name: "Schedule meeting", exact: true })
    .click();
  await expect(
    host.getByRole("heading", { name: "Project catch-up" }),
  ).toBeVisible();
  await host.reload();
  await expect(
    host.getByRole("heading", { name: "Project catch-up" }),
  ).toBeVisible();
  console.log("PASS schedule and reload persistence");
  await host.getByRole("button", { name: "New meeting", exact: true }).click();
  await host.getByLabel("Your name", { exact: true }).fill("Host tester");
  await host
    .getByLabel("Meeting name", { exact: true })
    .fill("Browser verification");
  await host
    .getByRole("button", { name: "Enable camera & microphone", exact: true })
    .click();
  await expect(host.locator(".lobby-preview video")).toBeVisible();
  await host
    .getByRole("dialog")
    .getByRole("button", { name: "Start meeting", exact: true })
    .click();
  await expect(
    host.getByText("Ready for your guests", { exact: false }),
  ).toBeVisible({ timeout: 30000 });
  console.log("PASS host signaling connected");
  const link = host.url();
  const guestContext = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    permissions: ["camera", "microphone"],
  });
  contexts.push(guestContext);
  const guest = await guestContext.newPage();
  guest.on("pageerror", (error) => errors.push(error.message));
  await guest.goto(link);
  await guest.getByLabel("Your name", { exact: true }).fill("Guest tester");
  await guest
    .getByRole("button", { name: "Enable camera & microphone", exact: true })
    .click();
  await expect(guest.locator(".lobby-preview video")).toBeVisible();
  await guest
    .getByRole("button", { name: "Join meeting", exact: true })
    .click();
  await expect(host.locator(".participant-tile")).toHaveCount(2, {
    timeout: 30000,
  });
  await expect(guest.locator(".participant-tile")).toHaveCount(2, {
    timeout: 30000,
  });
  await expect
    .poll(
      () =>
        host
          .locator(".participant-tile video")
          .evaluateAll(
            (videos) => videos.filter((v) => v.videoWidth > 0).length,
          ),
      { timeout: 30000 },
    )
    .toBe(2);
  await expect
    .poll(
      () =>
        guest
          .locator(".participant-tile video")
          .evaluateAll(
            (videos) => videos.filter((v) => v.videoWidth > 0).length,
          ),
      { timeout: 30000 },
    )
    .toBe(2);
  console.log("PASS two real WebRTC peers receive media");
  await host.getByRole("button", { name: "Open chat", exact: true }).click();
  await host
    .getByRole("textbox", { name: "Message everyone" })
    .fill("Hello from the host");
  await host.getByRole("button", { name: "Send message", exact: true }).click();
  await guest.getByRole("button", { name: "Open chat", exact: true }).click();
  await expect(
    guest.getByText("Hello from the host", { exact: true }),
  ).toBeVisible();
  await guest
    .getByRole("textbox", { name: "Message everyone" })
    .fill("Hello back");
  await guest
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await expect(host.getByText("Hello back", { exact: true })).toBeVisible();
  console.log("PASS bidirectional participant chat");
  const thirdContext = await browser.newContext({
    permissions: ["camera", "microphone"],
  });
  contexts.push(thirdContext);
  const third = await thirdContext.newPage();
  third.on("pageerror", (error) => errors.push(error.message));
  await third.goto(link);
  await third.getByLabel("Your name", { exact: true }).fill("Third tester");
  await third
    .getByRole("button", { name: "Join meeting", exact: true })
    .click();
  await expect(third.locator(".participant-tile")).toHaveCount(3, {
    timeout: 30000,
  });
  await third
    .getByRole("button", { name: "Turn camera on", exact: true })
    .click();
  await third
    .getByRole("button", { name: "Unmute microphone", exact: true })
    .click();
  await expect(
    host
      .locator(".participant-tile")
      .filter({ hasText: "Third tester" })
      .locator(".participant-mic"),
  ).not.toHaveClass(/muted/);
  for (const participant of [host, guest, third]) {
    await expect(participant.locator(".participant-tile")).toHaveCount(3, {
      timeout: 30000,
    });
    await expect
      .poll(
        () =>
          participant
            .locator(".participant-tile video")
            .evaluateAll(
              (videos) => videos.filter((v) => v.videoWidth > 0).length,
            ),
        { timeout: 30000 },
      )
      .toBe(3);
  }
  await third
    .getByRole("button", { name: "Leave meeting", exact: true })
    .click();
  await third
    .getByRole("dialog")
    .getByRole("button", { name: "Leave meeting", exact: true })
    .click();
  await expect(host.locator(".participant-tile")).toHaveCount(2);
  console.log(
    "PASS three-participant media mesh, joining without devices, device activation, and guest departure",
  );
  await host
    .getByRole("button", { name: "Record meeting", exact: true })
    .click();
  await host.getByRole("radio", { name: /Local only/ }).check();
  await host
    .getByRole("button", { name: "Start recording", exact: true })
    .click();
  await expect(host.locator(".recording-banner")).toContainText(
    "You are recording",
  );
  await expect(guest.locator(".recording-banner")).toContainText(
    "Host tester is recording",
  );
  await guest
    .getByRole("button", { name: "Mute microphone", exact: true })
    .click();
  await expect(
    host
      .locator(".participant-tile")
      .filter({ hasText: "Guest tester" })
      .locator(".participant-mic"),
  ).toHaveClass(/muted/);
  await host.screenshot({ path: "/tmp/gather-qa/call.png", fullPage: true });
  // Exercise presentation track replacement with a synthetic screen, never the host desktop.
  await host.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#2157b4";
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = "white";
      ctx.font = "50px sans-serif";
      ctx.fillText("Test presentation", 150, 150);
      return canvas.captureStream(15);
    };
  });
  await host.getByRole("button", { name: "Share screen", exact: true }).click();
  await expect(
    guest.locator(".participant-tile").filter({ hasText: "Host tester" }),
  ).toHaveClass(/sharing/);
  await host.waitForTimeout(2500);
  await host.getByRole("button", { name: "Stop sharing", exact: true }).click();
  await expect(
    guest.locator(".participant-tile").filter({ hasText: "Host tester" }),
  ).not.toHaveClass(/sharing/);
  console.log("PASS screen track replacement and participant notification");
  await host
    .getByRole("button", { name: "Stop recording", exact: true })
    .last()
    .click();
  await expect(host.getByRole("status")).toContainText(
    "Recording saved on this device",
    { timeout: 20000 },
  );
  await expect(guest.locator(".recording-banner")).toHaveCount(0);
  await host
    .getByRole("button", { name: "Leave meeting", exact: true })
    .click();
  await host.getByRole("button", { name: "End meeting", exact: true }).click();
  await expect(
    guest.getByText("The host has left. This meeting has ended.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    host.getByRole("heading", { name: "Hello, Host." }),
  ).toBeVisible();
  await host
    .getByRole("button", { name: "Recordings", exact: false })
    .first()
    .click();
  await expect(
    host.getByRole("heading", { name: "Browser verification", exact: true }),
  ).toBeVisible();
  await host
    .getByRole("button", { name: "Play Browser verification", exact: true })
    .click();
  await expect
    .poll(
      () =>
        host.locator(".recording-player").evaluate((video) => video.videoWidth),
      { timeout: 10000 },
    )
    .toBe(1280);
  await expect
    .poll(
      () =>
        host
          .locator(".recording-player")
          .evaluate((video) => video.currentTime),
      { timeout: 10000 },
    )
    .toBeGreaterThan(0);
  // iPads and iPhones can't show VP9 WebM video, so recordings are MP4.
  const savedType = await host
    .locator(".recording-player")
    .evaluate(async (video) => (await (await fetch(video.currentSrc)).blob()).type);
  if (!/^video\/mp4;codecs=avc1/.test(savedType))
    throw new Error(`Expected an H.264 MP4 recording, got ${savedType}.`);
  console.log("PASS the recording is H.264 MP4, which iPads and iPhones play");
  await host.getByRole("button", { name: "Close dialog", exact: true }).click();
  await host.reload();
  await host
    .getByRole("button", { name: "Recordings", exact: false })
    .first()
    .click();
  await expect(
    host.getByRole("heading", { name: "Browser verification", exact: true }),
  ).toBeVisible();
  console.log(
    "PASS composed recording playback at 1280px and reload persistence",
  );
  await host
    .getByRole("button", {
      name: "Save Browser verification to Drive",
      exact: true,
    })
    .click();
  await expect(
    host.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(
    host.getByLabel("Google OAuth client ID", { exact: true }),
  ).toBeVisible();
  console.log("PASS unconnected upload offers Google configuration");
  await host.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      host.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    )
    .toBe(false);
  console.log(JSON.stringify({ result: "PASS", pageErrors: errors }));
  if (errors.length) throw new Error(errors.join("\n"));
} catch (error) {
  for (let i = 0; i < contexts.length; i++) {
    const page = contexts[i].pages()[0];
    await page
      ?.screenshot({ path: `/tmp/gather-qa/failure-${i}.png`, fullPage: true })
      .catch(() => {});
    console.error(
      `PAGE ${i}:`,
      (
        await page
          ?.locator("body")
          .innerText()
          .catch(() => "")
      )?.slice(-5000),
    );
  }
  throw error;
} finally {
  await browser.close();
}
