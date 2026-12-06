import { spawn } from 'node:child_process';
import { mkdtemp, rm, readdir, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { chromium, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
const root = process.cwd(), temp = await mkdtemp(tmpdir() + '/gather-cloud-');
const key = 'integration-key-' + randomBytes(24).toString('hex');
const children = [], errors = [], logs = [];
const encryptionKey = randomBytes(32).toString('base64');
let browser;
const delay = ms => new Promise(r => setTimeout(r, ms));
const request = async (port, path, value) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: value === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: value === undefined ? undefined : JSON.stringify(value) });
  const data = await r.json(); if (!r.ok) throw new Error(data.error); return data;
};
function launch(file, port, more = {}, preload = false) {
  const child = spawn(process.execPath, [...(preload ? ['--import', './tests/cloud/fake-google.mjs'] : []), file], { cwd: root, env: { ...process.env,
    PORT: String(port), HOST: '127.0.0.1', CLOUD_API_KEY: key, CLOUD_STATE_KEY: encryptionKey,
    CLOUD_ALLOWED_ORIGINS: 'http://127.0.0.1:5173', CLOUD_STATE_PATH: temp + '/state.enc',
    RECORDER_API_KEY: key, RECORDER_DATA_PATH: `${temp}/recorder-${port}`, TEST_MEDIA_PATH: temp + '/uploads',
    GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test', GOOGLE_REFRESH_TOKEN: 'test', GOOGLE_DRIVE_FOLDER_ID: 'test-folder',
    CHROME_PATH: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => logs.push(d.toString())); child.stderr.on('data', d => logs.push(d.toString())); children.push(child); return child;
}
try {
  let coordinator = launch('cloud/server.mjs', 18788);
  launch('cloud/recorder-service.mjs', 18790, {}, true); launch('cloud/recorder-service.mjs', 18791, {}, true);
  for (let n = 0; n < 30; n++) { try { await request(18788, '/api/status'); await request(18790, '/health'); await request(18791, '/health'); break; } catch { await delay(500); } }
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['camera', 'microphone'] });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:5173');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Cloud coordinator URL', { exact: true }).fill('http://127.0.0.1:18788');
  await page.getByLabel('Coordinator access key', { exact: true }).fill(key);
  await page.getByRole('button', { name: 'Connect cloud server', exact: true }).click();
  await expect(page.getByText('Server connected', { exact: true })).toBeVisible();
  for (const [name, port, minutes] of [['Primary server', 18790, 1], ['Backup server', 18791, 2]]) {
    await page.getByRole('button', { name: 'Add provider', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Provider name', { exact: true }).fill(name);
    await dialog.getByLabel('Recorder endpoint', { exact: true }).fill(`http://127.0.0.1:${port}`);
    await dialog.getByLabel('Recorder access key', { exact: true }).fill(key);
    await dialog.getByLabel('Available recording minutes', { exact: true }).fill(String(minutes));
    await dialog.getByRole('button', { name: 'Add provider', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const card = page.locator('.cloud-provider').filter({ hasText: name });
    await card.getByRole('button', { name: 'Check connection', exact: true }).click();
    await expect(card.getByText('Verified', { exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Move Backup server up', exact: true }).click();
  await expect(page.locator('.cloud-provider').first()).toContainText('Backup server');
  await page.getByRole('button', { name: 'Move Backup server down', exact: true }).click();
  await expect(page.locator('.cloud-provider').first()).toContainText('Primary server');
  await page.getByLabel('Prefer cloud recording for Drive destinations').check();
  await mkdir('/tmp/gather-qa', { recursive: true });
  await page.locator('.cloud-settings').screenshot({ path: '/tmp/gather-qa/cloud-settings.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log('PASS provider connection, ordering, preference and mobile layout');
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  await page.getByLabel('Your name', { exact: true }).fill('Cloud test host');
  await page.getByLabel('Meeting name', { exact: true }).fill('Real server recording test');
  await page.getByRole('button', { name: 'Enable camera & microphone', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start meeting', exact: true }).click();
  await expect(page.getByText('Ready for your guests', { exact: false })).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Record meeting', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Cloud with automatic failover', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Start recording', exact: true }).click();
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[0]?.segments[0]?.status, { timeout: 60000 }).toBe('recording');
  await expect(page.locator('.participant-tile').filter({ hasText: 'Cloud recorder' })).toHaveCount(1);
  console.log('PASS real cloud Chromium joins meeting and captures media');
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[0]?.segments[1]?.status, { timeout: 60000 }).toBe('recording');
  let status = await request(18788, '/api/status'), session = status.sessions[0];
  expect(session.segments[1].providerName).toBe('Backup server');
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[0]?.segments[0]?.status, { timeout: 30000 }).toBe('completed');
  await delay(3500);
  console.log('PASS quota-triggered failover to a second real recorder service');
  await page.getByRole('button', { name: 'Stop recording', exact: true }).first().click();
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[0]?.status, { timeout: 30000 }).toBe('completed');
  session = (await request(18788, '/api/status')).sessions[0];
  expect(session.segments).toHaveLength(2); expect(session.segments.every(j => !!j.driveUrl)).toBe(true);
  const uploads = await readdir(temp + '/uploads'); expect(uploads).toHaveLength(2);
  for (const file of uploads) {
    const bytes = await readFile(temp + '/uploads/' + file);
    expect(bytes.length).toBeGreaterThan(10000); expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    const playable = await page.evaluate(async encoded => {
      const blob = await (await fetch(`data:video/webm;base64,${encoded}`)).blob(), url = URL.createObjectURL(blob), video = document.createElement('video');
      video.src = url; video.muted = true;
      return new Promise(resolve => { video.onloadeddata = () => { resolve({ width: video.videoWidth, height: video.videoHeight }); URL.revokeObjectURL(url); }; video.onerror = () => resolve({ error: true }); });
    }, bytes.toString('base64'));
    expect(playable).toEqual({ width: 1280, height: 720 });
  }
  const stored = await page.evaluate(async () => (await import('/src/lib/storage.ts')).listRecordings());
  expect(stored).toHaveLength(0);
  expect(errors).toEqual([]);
  console.log('PASS both server segments are playable; Drive-only capture wrote no browser recording');
  await page.getByRole('button', { name: 'Record meeting', exact: true }).click();
  await page.getByRole('radio', { name: /^Both / }).check();
  await page.getByRole('button', { name: 'Start recording', exact: true }).click();
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[1]?.segments[0]?.status, { timeout: 45000 }).toBe('recording');
  const activeId = (await request(18788, '/api/status')).sessions[1].segments[0].id;
  coordinator.kill('SIGTERM'); await new Promise(resolve => coordinator.on('exit', resolve));
  coordinator = launch('cloud/server.mjs', 18788);
  await expect.poll(async () => { try { return (await request(18788, '/api/status')).sessions[1]?.segments[0]?.id; } catch { return ''; } }, { timeout: 15000 }).toBe(activeId);
  await delay(5000);
  await page.getByRole('button', { name: 'Stop recording', exact: true }).first().click();
  await expect.poll(async () => (await request(18788, '/api/status')).sessions[1]?.status, { timeout: 30000 }).toBe('completed');
  await expect.poll(() => page.evaluate(async () => (await import('/src/lib/storage.ts')).listRecordings()), { timeout: 10000 }).toHaveLength(1);
  const local = await page.evaluate(async () => (await import('/src/lib/storage.ts')).listRecordings());
  expect(local[0].destination).toBe('local'); expect(local[0].localAvailable).toBe(true); expect(local[0].size).toBeGreaterThan(1000);
  expect((await request(18788, '/api/status')).sessions[1].segments).toHaveLength(1);
  expect(errors).toEqual([]);
  console.log('PASS cloud Both preserves its local copy; durable coordinator restart resumes the same job');
} catch (error) { console.error(logs.join('')); throw error; }
finally {
  await browser?.close();
  for (const child of children) child.kill('SIGTERM');
  await Promise.all(children.map(child => new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.on('exit', resolve); setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000).unref(); })));
  await rm(temp, { recursive: true, force: true });
}
