export interface CloudProvider {
  id: string; name: string; endpoint: string; budgetSeconds: number; usedSeconds: number;
  remainingSeconds: number; enabled: boolean; health: 'unchecked' | 'ready' | 'error'; error?: string;
}
export interface CloudSegment {
  id: string; providerName: string; status: string; requestedAt: number; startedAt?: number;
  endedAt?: number; lastMediaAt?: number; driveId?: string; driveUrl?: string; error?: string;
}
export interface CloudSession {
  id: string; meetingId: string; title: string; status: string; createdAt: number; endedAt?: number;
  segments: CloudSegment[]; gaps: { from: number; to: number }[];
  events: { at: number; type: string; message: string }[];
}
export interface CloudStatus { protocol: string; providers: CloudProvider[]; sessions: CloudSession[] }
export const cloudTerminal = (s: string) => ['completed', 'failed', 'interrupted'].includes(s);
class CloudClient {
  private key = '';
  private endpoint = '';
  get connected() { return !!this.key; }
  get preferred() { try { return localStorage.getItem('gather-cloud-preferred') === 'true'; } catch { return false; } }
  setPreferred(value: boolean) { localStorage.setItem('gather-cloud-preferred', String(value)); }
  get savedEndpoint() { try { return localStorage.getItem('gather-cloud-endpoint') || ''; } catch { return ''; } }
  async connect(endpoint: string, key: string) {
    const url = new URL(endpoint);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Enter an HTTPS coordinator URL. Localhost may use HTTP.');
    this.endpoint = url.href.replace(/\/$/, ''); this.key = key;
    try {
      const status = await this.status();
      if (status.protocol !== 'gather-cloud/1') throw new Error('This is not a Gather cloud coordinator.');
      localStorage.setItem('gather-cloud-endpoint', this.endpoint);
      return status;
    } catch (e) { this.key = ''; throw e; }
  }
  disconnect() { this.key = ''; }
  async request<T>(path: string, data?: unknown): Promise<T> {
    if (!this.key) throw new Error('Connect your cloud coordinator in Settings first.');
    const r = await fetch(this.endpoint + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(30000), redirect: 'error' });
    const result = await r.json();
    if (!r.ok) { const error = Object.assign(new Error(result.error || `Cloud service returned HTTP ${r.status}.`), { definitive: true }); throw error; }
    return result;
  }
  status() { return this.request<CloudStatus>('/api/status'); }
  addProvider(data: { name: string; endpoint: string; token: string; budgetMinutes: number }) { return this.request<CloudProvider[]>('/api/providers', data); }
  change(id: string, action: string, value?: unknown) { return this.request<CloudProvider[]>(`/api/providers/${id}/change`, { action, value }); }
  check(id: string) { return this.request<CloudProvider[]>(`/api/providers/${id}/check`, {}); }
  start(id: string, meetingId: string, title: string, recorderToken: string) { return this.request<CloudSession>('/api/sessions', { id, meetingId, title, recorderToken }); }
  session(id: string) { return this.request<CloudSession>(`/api/sessions/${id}`); }
  stop(id: string) { return this.request<CloudSession>(`/api/sessions/${id}/stop`, {}); }
}
export const cloud = new CloudClient();
