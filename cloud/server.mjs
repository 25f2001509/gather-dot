import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { Coordinator, coverage } from './coordinator.mjs';
import { authorized, body, json, required, RecorderAdapter } from './http.mjs';

const apiKey = required('CLOUD_API_KEY', 24), encryptionKey = Buffer.from(required('CLOUD_STATE_KEY'), 'base64');
if (encryptionKey.length !== 32) throw new Error('CLOUD_STATE_KEY must be 32 random bytes encoded as base64.');
const origins = new Set(required('CLOUD_ALLOWED_ORIGINS').split(',').map(x => x.trim()));
const statePath = resolve(process.env.CLOUD_STATE_PATH || './.cloud-data/coordinator.enc');
await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
let state = { providers: [], sessions: [] };
try {
  const file = JSON.parse(await readFile(statePath, 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(file.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
  state = JSON.parse(Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString());
} catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read encrypted coordinator state. Check CLOUD_STATE_KEY and your volume.'); }
async function persist() {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
  await writeFile(statePath + '.tmp', JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 });
  await rename(statePath + '.tmp', statePath);
}
const engine = new Coordinator(state, new RecorderAdapter(), persist);
let queue = Promise.resolve();
function serial(fn) { const result = queue.then(fn); queue = result.catch(() => {}); return result; }
const publicSession = s => { const { recorderToken, ...view } = s; return { ...view, gaps: coverage(s.segments) }; };
const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !origins.has(origin)) return json(res, 403, { error: 'Origin is not allowed.' });
  if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (!authorized(req, apiKey)) return json(res, 401, { error: 'Cloud access key is incorrect.' });
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const input = ['POST', 'PUT'].includes(req.method) ? await body(req) : {};
    const result = await serial(async () => {
      if (req.method === 'GET' && path === '/api/status') return { protocol: 'gather-cloud/1', providers: engine.providers(), sessions: state.sessions.map(publicSession) };
      if (req.method === 'POST' && path === '/api/providers') return engine.addProvider(input);
      const provider = path.match(/^\/api\/providers\/([a-zA-Z0-9-]+)\/(check|change)$/);
      if (req.method === 'POST' && provider) return provider[2] === 'check' ? engine.check(provider[1]) : engine.changeProvider(provider[1], input.action, input.value);
      if (req.method === 'POST' && path === '/api/sessions') return publicSession(await engine.start(input));
      const session = path.match(/^\/api\/sessions\/([a-zA-Z0-9-]+)(\/stop)?$/);
      if (session) {
        const found = state.sessions.find(s => s.id === session[1]);
        if (!found) throw new Error('Recording not found.');
        if (req.method === 'GET') return publicSession(found);
        if (req.method === 'POST' && session[2]) return publicSession(await engine.stop(found.id));
      }
      throw new Error('Unknown cloud operation.');
    });
    json(res, 200, result);
  } catch (error) { json(res, 400, { error: error.message }); }
});
let ticking = false;
const timer = setInterval(() => {
  if (ticking) return; ticking = true;
  void serial(() => engine.tick()).catch(() => console.error('Cloud coordinator tick failed; check service connectivity and state volume.')).finally(() => { ticking = false; });
}, 2000);
server.listen(Number(process.env.PORT || 8788), process.env.HOST || '0.0.0.0', () => console.log('Gather cloud coordinator listening.'));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { clearInterval(timer); server.close(() => process.exit(0)); });
