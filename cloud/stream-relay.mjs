// YouTube live stream relay. A host's browser composes the meeting exactly as
// a recording and sends it here in one-second WebM pieces; ffmpeg converts it
// to H.264/AAC and pushes it to YouTube over RTMPS. Browsers cannot send RTMP
// themselves, which is why this small service exists.
//
// One stream per meeting. The stream key stays in this process's memory and
// is never returned or logged.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { authorized, body, json, required } from './http.mjs';
import { YOUTUBE_RTMPS, explainFailure, ffmpegArgs, parseStreamRequest, streamTarget } from './stream-target.mjs';

const apiKey = required('RELAY_API_KEY', 24);
const origins = new Set(required('RELAY_ALLOWED_ORIGINS').split(',').map((x) => x.trim()).filter(Boolean));
const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
// For local testing only: send to another RTMP server instead of YouTube.
const targetBase = process.env.RELAY_TARGET_BASE || YOUTUBE_RTMPS;
const MAX_CHUNK = 16 * 1024 * 1024;
const MAX_PENDING = 30; // out-of-order pieces held while waiting for a gap
const IDLE_MS = 30_000; // the browser stopped sending: end the stream
const streams = new Map();

const view = (s) => ({ id: s.id, meetingId: s.meetingId, status: s.status, startedAt: s.startedAt, bytes: s.bytes, error: s.error });
const failure = (message, status) => Object.assign(new Error(message), { status });

function start(input) {
  const settings = parseStreamRequest(input);
  for (const s of streams.values())
    if (s.meetingId === settings.meetingId && s.status === 'live') throw failure('This meeting is already live on YouTube. Only one stream is allowed per meeting.', 409);
  const child = spawn(ffmpegPath, ffmpegArgs(settings, streamTarget(settings.streamKey, targetBase)), { stdio: ['pipe', 'ignore', 'pipe'] });
  const s = { id: randomUUID(), meetingId: settings.meetingId, child, status: 'live', startedAt: Date.now(), bytes: 0,
    next: 0, pending: new Map(), lastChunk: Date.now(), writing: Promise.resolve(), stderr: '', error: undefined };
  child.stderr.on('data', (data) => { s.stderr = (s.stderr + data).slice(-4000); });
  child.stdin.on('error', () => {}); // ffmpeg exited; reported by the exit handler
  child.on('error', () => { s.status = 'failed'; s.error = 'The relay could not start ffmpeg. Install ffmpeg on the relay server.'; });
  child.on('exit', (code) => {
    if (s.status === 'live') { s.status = code === 0 ? 'ended' : 'failed'; if (code) s.error = explainFailure(s.stderr); }
    else if (s.status === 'stopping') s.status = 'ended';
    setTimeout(() => streams.delete(s.id), 120_000).unref();
  });
  streams.set(s.id, s);
  return s;
}

/** Writes pieces to ffmpeg in order; retries of a piece already written are ignored. */
async function write(s, seq, data) {
  if (s.status !== 'live') throw failure(s.error || 'This stream has ended.', 409);
  s.lastChunk = Date.now();
  if (seq < s.next || s.pending.has(seq)) return;
  if (s.pending.size >= MAX_PENDING) throw failure('The stream fell too far behind.', 409);
  s.pending.set(seq, data);
  s.writing = s.writing.then(async () => {
    while (s.pending.has(s.next) && s.status === 'live') {
      const piece = s.pending.get(s.next);
      s.pending.delete(s.next);
      s.next++;
      s.bytes += piece.length;
      if (!s.child.stdin.write(piece)) await Promise.race([once(s.child.stdin, 'drain'), once(s.child, 'exit')]);
    }
  });
  await s.writing;
}

async function stop(s) {
  if (s.status !== 'live') return s;
  s.status = 'stopping';
  s.child.stdin.end();
  const exited = once(s.child, 'exit').then(() => true);
  if (!(await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 10_000))]))) s.child.kill('SIGKILL');
  s.status = 'ended';
  return s;
}

async function raw(req) {
  const parts = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > MAX_CHUNK) throw failure('Piece too large.', 413); parts.push(chunk); }
  return Buffer.concat(parts);
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !origins.has(origin)) return json(res, 403, { error: 'Origin is not allowed.' });
  if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (!authorized(req, apiKey)) return json(res, 401, { error: 'The relay access key is incorrect.' });
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { protocol: 'gather-relay/1' });
    if (req.method === 'POST' && url.pathname === '/streams') return json(res, 200, view(start(await body(req))));
    const match = url.pathname.match(/^\/streams\/([a-f0-9-]{36})(\/chunks)?$/);
    const s = match && streams.get(match[1]);
    if (!s) throw failure('Stream not found.', 404);
    if (req.method === 'POST' && match[2]) {
      const seq = Number(url.searchParams.get('seq'));
      if (!Number.isInteger(seq) || seq < 0) throw failure('Missing piece number.', 400);
      await write(s, seq, await raw(req));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && !match[2]) return json(res, 200, view(s));
    if (req.method === 'DELETE' && !match[2]) return json(res, 200, view(await stop(s)));
    throw failure('Unknown relay operation.', 404);
  } catch (error) {
    json(res, error.status || 400, { error: error.message });
  }
});

// End streams whose browser stopped sending (closed tab, lost connection).
const idle = setInterval(() => {
  for (const s of streams.values()) if (s.status === 'live' && Date.now() - s.lastChunk > IDLE_MS) void stop(s);
}, 5000);
server.listen(Number(process.env.PORT || 8792), process.env.HOST || '0.0.0.0', () => console.log('Gather stream relay listening.'));
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => { clearInterval(idle); for (const s of streams.values()) void stop(s); server.close(() => process.exit(0)); });
