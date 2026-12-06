import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { required } from './http.mjs';
const clientId = required('GOOGLE_CLIENT_ID'), clientSecret = required('GOOGLE_CLIENT_SECRET');
const redirect = 'http://localhost:8765/callback', state = randomBytes(24).toString('hex'), verifier = randomBytes(48).toString('base64url');
const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code',
  scope: 'https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent', state,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, redirect);
  if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) { res.writeHead(400); res.end('Invalid authorization response.'); return; }
  try {
    if (!url.searchParams.get('code')) throw new Error('Google authorization was not completed.');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret,
      code: url.searchParams.get('code'), redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }) });
    if (!r.ok) throw new Error('Google token exchange failed.');
    const token = await r.json();
    if (!token.refresh_token) throw new Error('Google did not return an offline refresh token.');
    const folder = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Gather Cloud Recordings', mimeType: 'application/vnd.google-apps.folder' }) });
    if (!folder.ok) throw new Error('Could not create the Drive recording folder.');
    const result = await folder.json();
    const directory = resolve('.cloud-data'); await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = resolve(directory, 'google.env');
    await writeFile(path, `GOOGLE_CLIENT_ID=${clientId}\nGOOGLE_CLIENT_SECRET=${clientSecret}\nGOOGLE_REFRESH_TOKEN=${token.refresh_token}\nGOOGLE_DRIVE_FOLDER_ID=${result.id}\n`, { mode: 0o600 });
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('Google Drive connected. Return to your terminal. You may close this tab.');
    console.log('Saved server Drive credentials to .cloud-data/google.env. Copy them into each recorder platform’s secret settings; do not commit this file.');
    server.close(); clearTimeout(timer);
  } catch (error) { res.writeHead(400); res.end(error.message); }
});
server.listen(8765, 'localhost', () => console.log(`Open this authorization link in your browser:\nhttps://accounts.google.com/o/oauth2/v2/auth?${params}`));
const timer = setTimeout(() => { console.error('Google setup timed out. Run it again to retry.'); server.close(); }, 10 * 60 * 1000);
