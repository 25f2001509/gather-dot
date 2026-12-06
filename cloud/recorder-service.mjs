import { createServer } from 'node:http';
import { readFile, writeFile, appendFile, mkdir, rename, readdir, unlink, stat } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { authorized, body, json, required } from './http.mjs';
import { ServerDrive } from './drive.mjs';

const key = required('RECORDER_API_KEY', 24), port = Number(process.env.PORT || 8790);
const dataDir = resolve(process.env.RECORDER_DATA_PATH || './.cloud-data/recorder');
const assetDir = resolve(process.env.RECORDER_ASSET_PATH || './dist');
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const drive = new ServerDrive(), jobs = new Map(), runtimes = new Map();
const mediaPath = id => `${dataDir}/${id}.webm`;
async function save(job) {
  const { recorderToken, uploading, ...safe } = job;
  await writeFile(`${dataDir}/${job.id}.json.tmp`, JSON.stringify(safe), { mode: 0o600 });
  await rename(`${dataDir}/${job.id}.json.tmp`, `${dataDir}/${job.id}.json`);
}
// Job writes are serialized, including chunk arrival, shutdown and upload acknowledgments.
const locks = new Map();
function serial(id, fn) { const result = (locks.get(id) || Promise.resolve()).then(fn); locks.set(id, result.catch(() => {})); return result; }
function view(job) {
  return { id: job.id, status: job.status, startedAt: job.startedAt, endedAt: job.endedAt, lastMediaAt: job.lastMediaAt,
    bytes: job.bytes, driveId: job.driveUrl ? job.driveId : undefined, driveUrl: job.driveUrl, error: job.error, meetingEnded: job.meetingEnded };
}
for (const file of await readdir(dataDir)) {
  if (!file.endsWith('.json')) continue;
  const job = JSON.parse(await readFile(`${dataDir}/${file}`, 'utf8'));
  if (['starting', 'recording', 'stopping'].includes(job.status)) {
    job.status = 'stopping'; job.endedAt = job.lastMediaAt || Date.now(); job.error = 'Recorder restarted; this segment may be incomplete.';
    await save(job);
  }
  jobs.set(job.id, job);
}
async function upload(job) {
  if (job.uploading || job.driveUrl || Date.now() < (job.retryAt || 0)) return;
  job.uploading = true;
  try {
    const file = await drive.upload(job, mediaPath(job.id), () => serial(job.id, () => save(job)));
    await serial(job.id, async () => {
      job.driveUrl = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
      job.driveId = file.id; job.bytes = Number(file.size || job.bytes); job.status = 'completed';
      delete job.uploadUrl; delete job.uploadError; await save(job);
    });
    await unlink(mediaPath(job.id)).catch(() => {});
  } catch (error) {
    job.uploadError = error.message; job.error = error.message;
    job.retryAt = Date.now() + 10000;
    job.uploadAttempts = (job.uploadAttempts || 0) + 1;
    if (job.uploadAttempts >= 6) job.status = 'failed';
    await serial(job.id, () => save(job));
  } finally { job.uploading = false; }
}
async function stop(job, reason) {
  const rt = runtimes.get(job.id);
  if (rt?.stopping) return rt.stopping;
  if (!rt) { if (job.status === 'starting') { job.status = 'failed'; job.error = 'Recorder did not start.'; await serial(job.id, () => save(job)); } return; }
  rt.stopping = (async () => {
    job.status = 'stopping'; if (reason) job.error = reason;
    // Closing the page before the final MediaRecorder chunk would truncate the file.
    try { await Promise.race([rt.page?.evaluate(() => window.gatherCapture?.stop()), new Promise((_, reject) => setTimeout(() => reject(new Error('Capture stop timed out.')), 15000))]); }
    catch { job.error ||= 'Recorder interrupted; this segment may be incomplete.'; }
    await rt.browser?.close().catch(() => {});
    job.endedAt = Date.now(); await serial(job.id, () => save(job));
    runtimes.delete(job.id);
    void upload(job);
  })();
  return rt.stopping;
}
async function launch(job, recorderToken) {
  const rt = { stopping: undefined, browser: undefined, page: undefined };
  runtimes.set(job.id, rt);
  try {
    rt.browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
      args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-dev-shm-usage'] });
    if (rt.stopping) { await rt.browser.close(); return; }
    const context = await rt.browser.newContext({ viewport: { width: 1280, height: 720 } });
    rt.page = await context.newPage();
    await rt.page.exposeBinding('gatherChunk', async (_, encoded) => {
      if (typeof encoded !== 'string' || encoded.length > 16 * 1024 * 1024) throw new Error('Invalid media chunk.');
      const chunk = Buffer.from(encoded, 'base64');
      await serial(job.id, async () => {
        await appendFile(mediaPath(job.id), chunk, { mode: 0o600 });
        job.bytes += chunk.length; job.lastMediaAt = Date.now();
        if (!job.startedAt) { job.startedAt = job.pendingStartAt || Date.now(); if (job.status === 'starting') job.status = 'recording'; }
        await save(job);
      });
    });
    await rt.page.exposeBinding('gatherEvent', async (_, type, value) => {
      if (type === 'started') job.pendingStartAt = Date.now();
      if (type === 'ended') job.meetingEnded = true;
      if (type === 'error' || type === 'ended') void stop(job, type === 'ended' ? 'Meeting ended.' : String(value).slice(0, 240));
    });
    rt.page.on('crash', () => { void stop(job, 'Recorder browser crashed.'); });
    await rt.page.goto(`http://127.0.0.1:${port}/__recorder`, { waitUntil: 'networkidle', timeout: 20000 });
    await rt.page.waitForFunction(() => !!window.gatherCapture, { timeout: 10000 });
    if (!rt.stopping) await rt.page.evaluate(input => window.gatherCapture.start(input), { meetingId: job.meetingId, title: job.title, recorderToken });
  } catch { await stop(job, 'Cloud recorder could not join the meeting. Check signaling and TURN connectivity.'); }
}
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  // Serve the bundled capture page to this machine's Chromium, independently of Sites sign-in.
  if (req.method === 'GET' && (path === '/__recorder' || path.startsWith('/assets/'))) {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (!local) return json(res, 403, { error: 'Capture assets are internal.' });
    const file = path === '/__recorder' ? resolve(assetDir, 'index.html') : resolve(assetDir, '.' + path);
    if (!file.startsWith(assetDir + '/')) return json(res, 404, {});
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' })[extname(file)] || 'application/octet-stream' }); res.end(data);
    } catch { json(res, 404, { error: 'Build the Gather assets before starting the recorder.' }); }
    return;
  }
  if (!authorized(req, key)) return json(res, 401, { error: 'Unauthorized.' });
  try {
    if (req.method === 'GET' && path === '/health') {
      await drive.health(); await stat(resolve(assetDir, 'index.html'));
      return json(res, 200, { protocol: 'gather-recorder/1', driveReady: true });
    }
    const match = path.match(/^\/jobs\/([a-zA-Z0-9-]{6,80})(?:\/(lease|stop|retry))?$/);
    if (!match) return json(res, 404, { error: 'Unknown operation.' });
    const id = match[1], operation = match[2];
    if (req.method === 'PUT' && !operation) {
      const input = await body(req);
      if (jobs.has(id)) return json(res, 200, view(jobs.get(id)));
      if (runtimes.size >= 2) return json(res, 429, { error: 'Recorder capacity reached.' });
      if (!/^[a-zA-Z0-9-]{6,80}$/.test(input.meetingId || '') || !/^[a-zA-Z0-9-]{6,80}$/.test(input.sessionId || '') ||
        typeof input.recorderToken !== 'string' || input.recorderToken.length < 24 || !Number.isInteger(input.limitSeconds) || input.limitSeconds < 1 || input.limitSeconds > 300) throw new Error('Invalid recording request.');
      const job = { id, meetingId: input.meetingId, sessionId: input.sessionId, title: String(input.title || 'Meeting').slice(0, 120),
        sequence: Number(input.sequence) || 1, limitSeconds: input.limitSeconds, requestedAt: Date.now(),
        leaseUntil: Date.now() + 45000, status: 'starting', bytes: 0 };
      // Mark before awaiting so concurrent retries are idempotent.
      jobs.set(id, job); await serial(id, () => save(job));
      void launch(job, input.recorderToken);
      return json(res, 200, view(job));
    }
    const job = jobs.get(id);
    if (!job) return json(res, 404, { error: 'Job not found.' });
    if (req.method === 'POST' && operation === 'lease') job.leaseUntil = Date.now() + 45000;
    if (req.method === 'POST' && operation === 'stop') void stop(job);
    if (req.method === 'POST' && operation === 'retry' && job.status === 'failed') {
      job.uploadAttempts = 0; job.retryAt = 0; job.status = 'stopping'; void upload(job);
    }
    json(res, 200, view(job));
  } catch (error) { json(res, 400, { error: error.message }); }
});
const timer = setInterval(() => {
  for (const job of jobs.values()) {
    if (['starting', 'recording'].includes(job.status)) {
      const now = Date.now();
      if (now > job.leaseUntil || (job.startedAt && now - job.startedAt >= job.limitSeconds * 1000)) void stop(job);
      else if ((!job.startedAt && now - job.requestedAt > 40000) || (job.lastMediaAt && now - job.lastMediaAt > 12000)) void stop(job, 'Recorder stopped receiving media.');
    } else if (job.status === 'stopping' && !runtimes.has(job.id)) void upload(job);
  }
}, 1000);
server.listen(port, process.env.HOST || '0.0.0.0', () => console.log('Gather cloud recorder listening.'));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  clearInterval(timer); await Promise.all([...jobs.values()].map(job => stop(job)));
  server.close(() => process.exit(0));
});
