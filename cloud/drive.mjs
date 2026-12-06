import { open, stat } from 'node:fs/promises';

// OAuth refresh credentials stay on the recorder service. No browser token is reused.
export class ServerDrive {
  constructor(env = process.env, request = fetch) { this.env = env; this.request = request; }
  async token() {
    if (this.access && this.expires > Date.now() + 60000) return this.access;
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = this.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) throw new Error('Server Google Drive credentials are missing.');
    const r = await this.request('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET, refresh_token: GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`Google authorization failed (HTTP ${r.status}).`);
    const data = await r.json(); this.access = data.access_token; this.expires = Date.now() + data.expires_in * 1000;
    return this.access;
  }
  async api(path, options = {}) {
    let r = await this.request(`https://www.googleapis.com/${path}`, { ...options, headers: { ...options.headers, Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(30000) });
    if (r.status === 401) { this.access = undefined; r = await this.request(`https://www.googleapis.com/${path}`, { ...options, headers: { ...options.headers, Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(30000) }); }
    if (!r.ok) throw new Error(`Google Drive returned HTTP ${r.status}.`);
    return r;
  }
  async health() {
    const folder = this.env.GOOGLE_DRIVE_FOLDER_ID;
    if (!folder || !/^[a-zA-Z0-9_-]+$/.test(folder)) throw new Error('Set the server Google Drive folder ID.');
    const r = await this.api(`drive/v3/files/${folder}?fields=id,mimeType,capabilities(canAddChildren)`);
    const f = await r.json();
    if (f.mimeType !== 'application/vnd.google-apps.folder' || !f.capabilities?.canAddChildren) throw new Error('Server cannot write to the selected Drive folder.');
  }
  async upload(job, path, persist) {
    const total = (await stat(path)).size;
    if (!total) throw new Error('Recorder produced no media.');
    if (!job.driveId) {
      const r = await this.api('drive/v3/files/generateIds?count=1&space=drive&type=files');
      job.driveId = (await r.json()).ids[0]; await persist();
    }
    // A response lost after Drive committed the file must not produce a duplicate.
    const exists = await this.request(`https://www.googleapis.com/drive/v3/files/${job.driveId}?fields=id,size,webViewLink`, {
      headers: { Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(15000) });
    if (exists.ok) {
      const file = await exists.json();
      if (Number(file.size) === total) return file;
    } else if (exists.status !== 404) throw new Error(`Could not verify the Drive file (HTTP ${exists.status}).`);
    if (!job.uploadUrl) {
      const name = `${new Date(job.startedAt || job.requestedAt).toISOString().replaceAll(':', '-')} ${job.title} — ${job.sessionId.slice(0, 8)} part ${String(job.sequence).padStart(3, '0')}.webm`;
      const r = await this.api('upload/drive/v3/files?uploadType=resumable&fields=id,size,webViewLink', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'video/webm', 'X-Upload-Content-Length': String(total) },
        body: JSON.stringify({ id: job.driveId, name, parents: [this.env.GOOGLE_DRIVE_FOLDER_ID], description: `Gather recording ${job.sessionId}; segment ${job.sequence}; started ${job.startedAt}; last media ${job.lastMediaAt}.`, mimeType: 'video/webm' }) });
      job.uploadUrl = r.headers.get('location');
      if (!job.uploadUrl?.startsWith('https://www.googleapis.com/')) throw new Error('Invalid Drive upload location.');
      await persist();
    }
    const query = await this.request(job.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Range': `bytes */${total}`, 'Content-Length': '0' }, signal: AbortSignal.timeout(15000) });
    if (query.ok) return query.json();
    if (query.status !== 308) {
      if (query.status === 404 || query.status === 410) { delete job.uploadUrl; await persist(); }
      throw new Error(`Drive upload session returned HTTP ${query.status}.`);
    }
    let offset = Number(query.headers.get('range')?.match(/bytes=0-(\d+)/)?.[1] ?? -1) + 1;
    if (offset < 0 || offset > total) throw new Error('Invalid Drive upload offset.');
    const handle = await open(path, 'r');
    try {
      while (offset < total) {
        const length = Math.min(8 * 1024 * 1024, total - offset), buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        if (bytesRead !== length) throw new Error('Server recovery file was truncated.');
        const r = await this.request(job.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'video/webm',
          'Content-Range': `bytes ${offset}-${offset + length - 1}/${total}` }, body: buffer, signal: AbortSignal.timeout(60000) });
        if (r.ok) return r.json();
        if (r.status !== 308) {
          if ([404, 410].includes(r.status)) { delete job.uploadUrl; await persist(); }
          throw new Error(`Drive upload interrupted (HTTP ${r.status}); the server recovery copy is retained.`);
        }
        const accepted = Number(r.headers.get('range')?.match(/bytes=0-(\d+)/)?.[1] ?? -1) + 1;
        if (accepted <= offset || accepted > offset + length) throw new Error('Drive did not acknowledge the uploaded bytes.');
        offset = accepted;
      }
      throw new Error('Drive has not confirmed the complete file.');
    } finally { await handle.close(); }
  }
}
