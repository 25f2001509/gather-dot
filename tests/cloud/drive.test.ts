import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ServerDrive } from '../../cloud/drive.mjs';
const env = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh', GOOGLE_DRIVE_FOLDER_ID: 'folder' };
describe('server Drive upload', () => {
  it('resumes at the offset confirmed by Drive after an interrupted upload', async () => {
    const dir = await mkdtemp(tmpdir() + '/gather-drive-'), path = dir + '/file.webm';
    const bytes = Buffer.alloc(1024 * 1024, 7); await writeFile(path, bytes);
    const puts: any[] = [];
    const request = async (url: string, options: any = {}) => {
      if (url.includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (url.includes('/files/existing')) return new Response('', { status: 404 });
      if (options.headers?.['Content-Range'] === `bytes */${bytes.length}`) return new Response('', { status: 308, headers: { range: 'bytes=0-262143' } });
      puts.push(options); return Response.json({ id: 'existing', size: String(bytes.length) });
    };
    try {
      const drive = new ServerDrive(env, request);
      const job: any = { driveId: 'existing', uploadUrl: 'https://www.googleapis.com/upload/resume' };
      const result = await drive.upload(job, path, async () => {});
      expect(result.id).toBe('existing'); expect(puts[0].headers['Content-Range']).toBe('bytes 262144-1048575/1048576');
      expect(puts[0].body.length).toBe(786432);
    } finally { await rm(dir, { recursive: true }); }
  });
  it('recognizes an already completed file when the final response was lost', async () => {
    const dir = await mkdtemp(tmpdir() + '/gather-drive-'); await writeFile(dir + '/a', 'test');
    let uploads = 0;
    const request = async (url: string) => {
      if (url.includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (url.includes('/files/same')) return Response.json({ id: 'same', size: '4' });
      uploads++; throw new Error('Unexpected duplicate upload');
    };
    try { expect((await new ServerDrive(env, request).upload({ driveId: 'same' }, dir + '/a', async () => {})).id).toBe('same'); expect(uploads).toBe(0); }
    finally { await rm(dir, { recursive: true }); }
  });
  it('invalidates an expired session while preserving the recovery file and Drive id', async () => {
    const dir = await mkdtemp(tmpdir() + '/gather-drive-'); await writeFile(dir + '/a', 'test');
    const request = async (url: string) => url.includes('oauth2') ? Response.json({ access_token: 'token', expires_in: 3600 }) : new Response('', { status: 404 });
    const job: any = { driveId: 'same', uploadUrl: 'https://www.googleapis.com/expired' };
    try { await expect(new ServerDrive(env, request).upload(job, dir + '/a', async () => {})).rejects.toThrow('HTTP 404'); expect(job.uploadUrl).toBeUndefined(); expect(job.driveId).toBe('same'); }
    finally { await rm(dir, { recursive: true }); }
  });
});
