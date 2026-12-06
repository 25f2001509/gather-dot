import { timingSafeEqual } from 'node:crypto';
export function authorized(req, key) {
  const got = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${key}`);
  return !!key && got.length === expected.length && timingSafeEqual(got, expected);
}
export function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}
export async function body(req, max = 16384) {
  const parts = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > max) throw new Error('Request too large.'); parts.push(chunk); }
  return JSON.parse(Buffer.concat(parts).toString() || '{}');
}
export function required(name, min = 1) {
  const value = process.env[name];
  if (!value || value.length < min) throw new Error(`Set ${name} before starting the cloud service.`);
  return value;
}
export class RecorderAdapter {
  async call(p, path, method = 'GET', data) {
    const r = await fetch(p.endpoint + path, { method, headers: { Authorization: `Bearer ${p.token}`, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!r.ok) { const e = new Error(`Recorder returned HTTP ${r.status}.`); e.definitive = [400, 401, 403, 402, 429].includes(r.status); throw e; }
    return r.json();
  }
  health(p) { return this.call(p, '/health'); }
  start(p, id, data) { return this.call(p, `/jobs/${id}`, 'PUT', data); }
  poll(p, id) { return this.call(p, `/jobs/${id}/lease`, 'POST', {}); }
  stop(p, id) { return this.call(p, `/jobs/${id}/stop`, 'POST', {}); }
}
