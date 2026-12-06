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
const context = await browser.newContext({
  permissions: ["camera", "microphone"],
  viewport: { width: 1280, height: 1000 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let nextId = 0,
  uploads = 0,
  sessionCount = 0,
  failUploads = false;
const files = new Map();
const sessions = new Map();
const expiredSessions = new Set();
await context.addInitScript(() => {
  window.google = {
    accounts: {
      oauth2: {
        initTokenClient: (options) => ({
          requestAccessToken: () =>
            options.callback({
              access_token: "test-only-token",
              expires_in: 3600,
            }),
        }),
        hasGrantedAllScopes: () => true,
        revoke: (_token, done) => done(),
      },
    },
  };
});
// Google is fully stubbed: these tests never write to a real account.
await context.route("https://www.googleapis.com/**", async (route) => {
  const request = route.request(),
    url = new URL(request.url()),
    method = request.method();
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
    "Access-Control-Expose-Headers": "Location,Range",
    "Content-Type": "application/json",
  };
  const reply = (body, status = 200, extra = {}) =>
    route.fulfill({
      status,
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
  if (url.pathname.endsWith("/about"))
    return reply({
      user: {
        displayName: "Drive test",
        emailAddress: "drive-test@example.com",
      },
    });
  if (url.pathname.endsWith("/generateIds"))
    return reply({ ids: [`test-file-${++nextId}`] });
  if (url.pathname === "/drive/v3/files" && method === "GET")
    return reply({ files: [{ id: "test-folder" }] });
  if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
    const session = `https://www.googleapis.com/upload/test-session/${++sessionCount}`;
    sessions.set(new URL(session).pathname, request.postDataJSON().id);
    return reply({}, 200, {
      Location: session,
    });
  }
  if (url.pathname.startsWith("/upload/test-session/") && method === "PUT") {
    if (expiredSessions.has(url.pathname))
      return reply({ error: { message: "Upload session expired." } }, 404);
    const id = sessions.get(url.pathname);
    if (request.headers()["content-range"]?.startsWith("bytes */")) {
      return files.has(id) ? reply(files.get(id)) : reply({}, 308);
    }
    uploads++;
    if (failUploads) {
      expiredSessions.add(url.pathname);
      return reply(
        { error: { message: "Test upload refused; retry later." } },
        403,
      );
    }
    const file = {
      id,
      size: String(request.postDataBuffer()?.length || 0),
      webViewLink: `https://drive.google.com/file/d/${id}/view`,
    };
    files.set(id, file);
    return reply(file);
  }
  if (url.pathname.startsWith("/drive/v3/files/")) {
    const file = files.get(url.pathname.split("/").at(-1));
    return reply(file || { error: { message: "Not found" } }, file ? 200 : 404);
  }
  throw new Error(`Unstubbed Google request: ${method} ${url}`);
});
async function snapshot() {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("gather-recordings");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(["recordings", "blobs", "chunks"]);
          const output = {};
          for (const name of ["recordings", "blobs", "chunks"]) {
            const req =
              name === "recordings"
                ? tx.objectStore(name).getAll()
                : tx.objectStore(name).getAllKeys();
            req.onsuccess = () => (output[name] = req.result);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(output);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}
async function chooseAndRecord(label) {
  await page
    .getByRole("button", { name: "Record meeting", exact: true })
    .click();
  await page.getByRole("radio", { name: new RegExp(`^${label}`) }).check();
  await page
    .getByRole("button", { name: "Start recording", exact: true })
    .click();
  await expect(page.locator(".recording-banner")).toBeVisible();
  await page.waitForTimeout(2200);
  await page
    .getByRole("button", { name: "Stop recording", exact: true })
    .last()
    .click();
  await expect(page.locator(".recording-banner")).toHaveCount(0);
}
try {
  await page.goto("http://127.0.0.1:5173");
  await page.getByRole("button", { name: "Your profile settings" }).click();
  await page
    .getByLabel("Google OAuth client ID", { exact: true })
    .fill("test.apps.googleusercontent.com");
  await page.getByRole("radio", { name: /^Both/ }).check();
  await page.reload();
  await page.getByRole("button", { name: "Your profile settings" }).click();
  await expect(page.getByRole("radio", { name: /^Both/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Google Drive only/ }).check();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await page.getByRole("button", { name: "New meeting", exact: true }).click();
  await page
    .getByLabel("Your name", { exact: true })
    .fill("Destination tester");
  await page
    .getByRole("button", { name: "Enable camera & microphone", exact: true })
    .click();
  await expect(page.locator(".lobby-preview video")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start meeting", exact: true })
    .click();
  await expect(
    page.getByText("Ready for your guests", { exact: false }),
  ).toBeVisible({ timeout: 30000 });
  await page
    .getByRole("button", { name: "Record meeting", exact: true })
    .click();
  await expect(
    page.getByRole("radio", { name: /^Google Drive only/ }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Start recording", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Connect Google Drive", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Start recording", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: "/tmp/gather-qa/destinations-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "/tmp/gather-qa/destinations-mobile.png",
    fullPage: true,
  });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    )
    .toBe(false);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page
    .getByRole("button", { name: "Start recording", exact: true })
    .click();
  await page.waitForTimeout(2200);
  expect(uploads).toBe(0);
  await page
    .getByRole("button", { name: "Stop recording", exact: true })
    .last()
    .click();
  await expect
    .poll(async () => {
      const s = await snapshot();
      return s.recordings.find((r) => r.destination === "drive")?.status;
    })
    .toBe("saved");
  let state = await snapshot();
  const driveRecord = state.recordings.find((r) => r.destination === "drive");
  expect(driveRecord.localAvailable).toBe(false);
  expect(state.blobs).not.toContain(driveRecord.id);
  expect(state.chunks).toHaveLength(0);
  expect(uploads).toBe(1);
  console.log(
    "PASS Drive-only uploads on stop, removes media/checkpoints, preserves metadata; no upload while recording",
  );
  await chooseAndRecord("Local only");
  await expect
    .poll(async () => {
      const s = await snapshot();
      return s.recordings.find((r) => r.destination === "local")?.status;
    })
    .toBe("local");
  state = await snapshot();
  const localRecord = state.recordings.find((r) => r.destination === "local");
  expect(state.blobs).toContain(localRecord.id);
  expect(uploads).toBe(1);
  console.log(
    "PASS Local-only does not upload even with Google Drive connected",
  );
  await chooseAndRecord("Both");
  await expect
    .poll(async () => {
      const s = await snapshot();
      return s.recordings.find((r) => r.destination === "both")?.status;
    })
    .toBe("saved");
  state = await snapshot();
  const bothRecord = state.recordings.find((r) => r.destination === "both");
  expect(state.blobs).toContain(bothRecord.id);
  expect(bothRecord.localAvailable).toBe(true);
  expect(uploads).toBe(2);
  console.log(
    "PASS Both retains the local video and confirms Google Drive storage",
  );
  failUploads = true;
  await chooseAndRecord("Google Drive only");
  await expect
    .poll(async () => {
      const s = await snapshot();
      return s.recordings.filter(
        (r) => r.destination === "drive" && r.status === "error",
      ).length;
    })
    .toBe(1);
  state = await snapshot();
  const failed = state.recordings.find(
    (r) => r.destination === "drive" && r.status === "error",
  );
  expect(state.blobs).toContain(failed.id);
  expect(failed.destination).toBe("drive");
  await page
    .getByRole("button", { name: "Leave meeting", exact: true })
    .click();
  await page.getByRole("button", { name: "End meeting", exact: true }).click();
  await page
    .getByRole("button", { name: "Recordings", exact: false })
    .first()
    .click();
  await expect(
    page.getByText("Google Drive only", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Local + Google Drive", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "On this device", exact: true })
    .click();
  await expect(page.locator(".recording-card")).toHaveCount(3);
  await page
    .getByRole("button", { name: "All recordings", exact: true })
    .click();
  const failedCard = page
    .locator(".recording-card")
    .filter({ hasText: "Upload needs retry" });
  failUploads = false;
  await failedCard.getByRole("button", { name: /Save .* to Drive/ }).click();
  await expect
    .poll(async () => {
      const s = await snapshot();
      return s.recordings.find((r) => r.id === failed.id)?.status;
    })
    .toBe("saved");
  state = await snapshot();
  expect(state.blobs).not.toContain(failed.id);
  expect(sessionCount).toBe(4);
  expect(Number(files.get(failed.driveId).size)).toBe(failed.size);
  console.log(
    "PASS failed Drive-only upload preserves recovery copy, retry removes it, local filter includes Both",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Recordings", exact: false })
    .first()
    .click();
  await expect(
    page.getByText("Google Drive only", { exact: true }),
  ).toHaveCount(2);
  await expect(
    page
      .locator(".recording-card")
      .filter({ hasText: "Google Drive only" })
      .getByRole("button", { name: /Download/ }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
  console.log(
    "PASS destination state survives reload; cloud-only cards have no missing-local download actions",
  );
} catch (error) {
  await page
    .screenshot({
      path: "/tmp/gather-qa/destination-failure.png",
      fullPage: true,
    })
    .catch(() => {});
  console.error((await page.locator("body").innerText()).slice(-6000));
  throw error;
} finally {
  await browser.close();
}
