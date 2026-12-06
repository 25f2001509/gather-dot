// Real-call check of co-hosts, reactions and chat controls. Start the dev
// server on port 5173, then run: node tests/moderation.browser.mjs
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
const pass = (message) => console.log(`PASS ${message}`);
/** Opens a side panel unless it is already showing (the buttons toggle). */
async function openPanel(page, button, heading) {
  const title = page.locator(".call-panel-heading h2", { hasText: heading });
  if (!(await title.count())) await page.getByRole("button", { name: button, exact: true }).click();
  await expect(title).toBeVisible();
}
const openChat = (page) => openPanel(page, "Open chat", "In-call messages");
const openPeople = (page) => openPanel(page, "Show participants", "People");
const openHostControls = (page) => openPanel(page, "Host controls", "Host controls");

try {
  const host = await join("Host", "http://127.0.0.1:5173", true);
  await expect(host.getByText("Ready for your guests", { exact: false })).toBeVisible({ timeout: 30000 });
  const cohost = await join("Cohost", host.url(), false);
  const guest = await join("Guest", host.url(), false);
  for (const page of [host, cohost, guest])
    await expect(page.locator(".participant-tile")).toHaveCount(3, { timeout: 30000 });

  // Roles: only the host can make co-hosts; co-hosts get the host controls.
  const hostControls = (page) => page.getByRole("button", { name: "Host controls", exact: true });
  await expect(hostControls(host)).toBeVisible();
  await expect(hostControls(cohost)).toHaveCount(0);
  await openPeople(host);
  await expect(guest.getByRole("button", { name: "Make co-host" })).toHaveCount(0);
  await host.locator(".people-list > div", { hasText: "Cohost" }).getByRole("button", { name: "Make co-host" }).click();
  await expect(hostControls(cohost)).toBeVisible();
  await expect(hostControls(guest)).toHaveCount(0);
  pass("the host makes someone a co-host, who then gets host controls; guests don't");

  // Reactions: a co-host limits them to one, and everyone's picker follows.
  await openHostControls(cohost);
  await cohost.getByRole("button", { name: "Turn reactions off" }).click();
  await expect(guest.getByRole("button", { name: "Send a reaction" })).toBeDisabled();
  await cohost.getByRole("checkbox", { name: "Allow Celebrate" }).click();
  await expect(guest.getByRole("button", { name: "Send a reaction" })).toBeEnabled();
  await guest.getByRole("button", { name: "Send a reaction" }).click();
  await expect(guest.getByRole("toolbar", { name: "Reactions" }).getByRole("button")).toHaveCount(1);
  await guest.getByRole("button", { name: "Celebrate", exact: true }).click();
  await expect(host.locator(".floating-reaction", { hasText: "Guest" })).toContainText("🎉");
  await expect(cohost.locator(".floating-reaction", { hasText: "Guest" })).toContainText("🎉");
  pass("a co-host limits reactions to 🎉; the guest's 🎉 floats up for everyone");

  // Chat: hosts-only, a co-host's message with a badge, deletion, chat off, clearing.
  await openChat(host);
  await host.getByRole("textbox", { name: "Message everyone" }).fill("Welcome, everyone");
  await host.getByRole("button", { name: "Send message", exact: true }).click();
  await cohost.getByRole("radio", { name: "Only the host and co-hosts can send" }).check();
  await openChat(guest);
  await expect(guest.getByText("Only the host and co-hosts can send messages.")).toBeVisible();
  await expect(guest.getByRole("textbox", { name: "Message everyone" })).toHaveCount(0);
  await expect(guest.locator(".chat-message", { hasText: "Welcome, everyone" })).toContainText("Host");
  await openChat(cohost);
  await cohost.getByRole("textbox", { name: "Message everyone" }).fill("Co-host here");
  await cohost.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(guest.locator(".chat-message", { hasText: "Co-host here" })).toContainText("Co-host");
  pass("hosts-only chat: the guest can read but not send; the co-host's message has a badge");
  await host.getByRole("button", { name: "Delete message from Cohost" }).click();
  await expect(guest.locator(".chat-message", { hasText: "Co-host here" })).toHaveCount(0);
  await expect(guest.getByRole("button", { name: /Delete message/ })).toHaveCount(0);
  pass("the host deletes a message for everyone; guests have no delete buttons");
  await openHostControls(host);
  await host.getByRole("radio", { name: "Chat off for everyone" }).check();
  await openChat(cohost);
  await expect(cohost.getByText("The host turned chat off.")).toBeVisible();
  await host.getByRole("button", { name: "Clear chat for everyone" }).click();
  await openChat(guest);
  await expect(guest.locator(".chat-message")).toHaveCount(0);
  pass("chat off stops everyone sending; clearing empties chat for everyone");

  // Removing the co-host takes the controls away again.
  await openPeople(host);
  await host.locator(".people-list > div", { hasText: "Cohost" }).getByRole("button", { name: "Remove co-host" }).click();
  await expect(hostControls(cohost)).toHaveCount(0);
  pass("removing the co-host role takes host controls away");

  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({ result: "PASS", pageErrors: errors }));
} finally {
  await browser.close();
}
