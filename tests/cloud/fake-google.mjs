// Test-only preload. Production services do not load this module.
import { randomUUID } from 'node:crypto';
import { writeFile, mkdir } from 'node:fs/promises';
const original = globalThis.fetch, files = new Map(), sessions = new Map();
globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'test-access-token', expires_in: 3600 });
  if (!url.startsWith('https://www.googleapis.com/')) return original(input, options);
  if (url.includes('files/generateIds')) return Response.json({ ids: [randomUUID()] });
  if (url.includes('files/test-folder')) return Response.json({ id: 'test-folder', mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: true } });
  if (url.includes('uploadType=resumable')) {
    const metadata = JSON.parse(options.body), location = 'https://www.googleapis.com/test-upload/' + metadata.id;
    sessions.set(location, { metadata, data: [] }); return new Response('', { status: 200, headers: { location } });
  }
  if (sessions.has(url)) {
    const session = sessions.get(url), range = options.headers['Content-Range'];
    if (range.startsWith('bytes */')) return new Response('', { status: 308 });
    session.data.push(Buffer.from(options.body));
    const [, start, end, total] = range.match(/bytes (\d+)-(\d+)\/(\d+)/);
    if (Number(end) + 1 === Number(total)) {
      const data = Buffer.concat(session.data), id = session.metadata.id;
      const dir = process.env.TEST_MEDIA_PATH; await mkdir(dir, { recursive: true }); await writeFile(`${dir}/${id}.webm`, data);
      const file = { id, size: String(data.length), webViewLink: `https://drive.google.com/file/d/${id}/view` }; files.set(id, file); return Response.json(file);
    }
    return new Response('', { status: 308, headers: { range: `bytes=0-${end}` } });
  }
  const id = new URL(url).pathname.split('/').at(-1);
  return files.has(id) ? Response.json(files.get(id)) : new Response('', { status: 404 });
};
