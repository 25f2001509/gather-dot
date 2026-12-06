import { randomUUID } from 'node:crypto';

export const terminal = status => ['completed', 'failed', 'interrupted'].includes(status);
const clampError = error => String(error?.message || error).slice(0, 240);

// A single durable coordinator owns provider reservations and all recording jobs.
// tick() and every mutation are serialized by the HTTP service, never by the browser.
export class Coordinator {
  constructor(state, adapter, persist = async () => {}, now = () => Date.now()) {
    this.state = state;
    this.adapter = adapter;
    this.persist = persist;
    this.now = now;
  }
  providers() {
    return this.state.providers.map(({ token, ...p }) => ({ ...p,
      remainingSeconds: Math.max(0, p.budgetSeconds - p.usedSeconds) }));
  }
  async addProvider(input) {
    if (this.state.sessions.some(s => !terminal(s.status))) throw new Error('Stop cloud recording before changing providers.');
    const url = new URL(input.endpoint);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTPS recorder endpoint (HTTP is allowed only on localhost).');
    if (!input.name?.trim() || input.name.length > 60 || typeof input.token !== 'string' || input.token.length < 24) throw new Error('Enter a provider name and recorder access key of at least 24 characters.');
    const minutes = Number(input.budgetMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 525600) throw new Error('Enter an available allowance between 1 and 525600 minutes.');
    const p = { id: randomUUID(), name: input.name.trim(), endpoint: url.href.replace(/\/$/, ''), token: input.token,
      budgetSeconds: Math.round(minutes * 60), usedSeconds: 0, enabled: true, health: 'unchecked' };
    this.state.providers.push(p);
    await this.persist();
    return this.providers();
  }
  async changeProvider(id, action, value) {
    if (this.state.sessions.some(s => !terminal(s.status))) throw new Error('Stop cloud recording before changing providers.');
    const list = this.state.providers, index = list.findIndex(p => p.id === id), p = list[index];
    if (!p) throw new Error('Provider not found.');
    if (action === 'remove') list.splice(index, 1);
    else if (action === 'move') {
      const next = index + (value === 'up' ? -1 : 1);
      if (next >= 0 && next < list.length) [list[index], list[next]] = [list[next], list[index]];
    } else if (action === 'enabled') p.enabled = !!value;
    else if (action === 'budget') {
      const minutes = Number(value);
      if (!Number.isFinite(minutes) || minutes < 0 || minutes > 525600) throw new Error('Invalid allowance.');
      p.budgetSeconds = Math.round(minutes * 60); p.usedSeconds = 0;
    } else throw new Error('Unknown provider action.');
    await this.persist();
    return this.providers();
  }
  async check(id) {
    const p = this.state.providers.find(p => p.id === id);
    if (!p) throw new Error('Provider not found.');
    try {
      const health = await this.adapter.health(p);
      if (health.protocol !== 'gather-recorder/1' || !health.driveReady) throw new Error('Recorder is not connected to Google Drive.');
      p.health = 'ready'; p.error = undefined;
    } catch (e) { p.health = 'error'; p.error = clampError(e); }
    p.checkedAt = this.now();
    await this.persist();
    return this.providers();
  }
  async start({ id = randomUUID(), meetingId, title, recorderToken }) {
    if (!/^[a-zA-Z0-9-]{6,80}$/.test(meetingId || '') || !/^[a-zA-Z0-9-]{6,80}$/.test(id)) throw new Error('Invalid meeting or recording ID.');
    if (typeof recorderToken !== "string" || recorderToken.length < 24) throw new Error("Missing recorder access token.");
    const existing = this.state.sessions.find(s => s.id === id);
    if (existing) return existing; // Retrying a timed-out request must not create a second recording.
    if (this.state.sessions.some(s => !terminal(s.status))) throw new Error('Another cloud recording is still active.');
    if (!this.state.providers.some(p => p.enabled && p.health === 'ready' && p.budgetSeconds - p.usedSeconds > 45)) throw new Error('Check a provider with at least one minute of available allowance first.');
    const session = { id, meetingId, recorderToken, title: String(title || 'Meeting').slice(0, 120), createdAt: this.now(),
      status: 'starting', segments: [], events: [], excluded: [] };
    this.state.sessions.push(session);
    await this.persist();
    await this.launch(session);
    return session;
  }
  event(s, type, message) { s.events.push({ at: this.now(), type, message }); }
  candidate(s, previous) {
    const usable = p => p.enabled && p.health === 'ready' && !s.excluded.includes(p.id) && p.budgetSeconds - p.usedSeconds > 45;
    // Rotate a healthy provider's files before consuming the next provider's allowance.
    if (previous && usable(previous)) return previous;
    const activeIds = new Set(s.segments.filter(j => ["starting", "recording"].includes(j.status)).map(j => j.providerId));
    return this.state.providers.find(p => usable(p) && !activeIds.has(p.id));
  }
  async launch(s, previous) {
    const p = this.candidate(s, previous);
    if (!p) {
      s.status = s.segments.some(j => j.status === 'recording') ? 'degraded' : 'stopping';
      if (!s.events.some(e => e.type === 'exhausted')) this.event(s, 'exhausted', 'No usable backup remains. Recording will stop when the current allowance ends.');
      await this.persist(); return;
    }
    const remaining = p.budgetSeconds - p.usedSeconds;
    // The previous recorder can still consume 30 seconds while its replacement starts.
    const reserve = previous?.id === p.id ? 30 : 0;
    const limitSeconds = Math.min(300, Math.floor(remaining - reserve));
    const job = { id: randomUUID(), providerId: p.id, providerName: p.name,
      status: 'starting', requestedAt: this.now(), limitSeconds,
      accountedSeconds: 0, startAttempts: 0 };
    s.segments.push(job); s.status = s.segments.length === 1 ? 'starting' : 'switching';
    this.event(s, 'starting', `Starting ${p.name}, segment ${s.segments.length}.`);
    // Persist the id before any external side effect. A restart retries exactly this id.
    await this.persist();
    await this.ensureStarted(s, job, p);
  }
  async ensureStarted(s, job, p) {
    job.startAttempts++;
    try {
      const data = await this.adapter.start(p, job.id, { meetingId: s.meetingId, title: s.title,
        sessionId: s.id, recorderToken: s.recorderToken, sequence: s.segments.indexOf(job) + 1, limitSeconds: job.limitSeconds, leaseSeconds: 45 });
      job.accepted = true; this.merge(job, data);
    } catch (error) {
      job.error = clampError(error);
      // Keep the original reservation during an ambiguous network error. The worker's
      // lease and hard limit bound any job accepted before the response was lost.
      if (this.now() - job.requestedAt >= 45000 || error.definitive) {
        job.status = 'failed'; s.excluded.push(p.id);
        this.event(s, 'failure', `${p.name} could not start: ${job.error}`);
      }
    }
    await this.persist();
  }
  merge(job, data) {
    if (data.id !== job.id || !['starting', 'recording', 'stopping', 'completed', 'failed', 'interrupted'].includes(data.status)) throw new Error('Invalid recorder response.');
    for (const key of ['status', 'startedAt', 'endedAt', 'lastMediaAt', 'driveId', 'driveUrl', 'bytes', 'error', 'meetingEnded']) {
      if (data[key] !== undefined) job[key] = data[key];
    }
    if (job.status === 'recording' && !Number.isFinite(job.startedAt)) throw new Error('Recorder did not confirm a media start time.');
    job.lastSeenAt = this.now();
  }
  account(p, job) {
    // Reserve startup/runtime during an outage rather than treating unknown usage as free.
    const end = job.endedAt || this.now(), start = job.startedAt || job.requestedAt;
    const seconds = Math.min(job.limitSeconds + 45, Math.max(0, Math.ceil((end - start) / 1000)));
    const delta = Math.max(0, seconds - job.accountedSeconds);
    p.usedSeconds += delta; job.accountedSeconds += delta;
  }
  async stop(id) {
    const s = this.state.sessions.find(s => s.id === id);
    if (!s) throw new Error('Recording not found.');
    if (terminal(s.status)) return s;
    s.status = 'stopping'; this.event(s, 'stop', 'Recording stop requested. Saving segments to Drive.');
    await this.persist();
    await this.tickSession(s);
    return s;
  }
  async tick() {
    for (const s of this.state.sessions.filter(s => !terminal(s.status))) await this.tickSession(s);
    for (const s of this.state.sessions.filter(s => terminal(s.status))) {
      for (const job of s.segments.filter(j => !j.driveUrl && this.now() - (j.reconciledAt || 0) > 30000).slice(-4)) {
        job.reconciledAt = this.now();
        const p = this.state.providers.find(p => p.id === job.providerId);
        if (!p) continue;
        try { this.merge(job, await this.adapter.stop(p, job.id)); } catch { /* retain unavailable marker */ }
      }
      if (s.segments.length && s.segments.every(j => j.status === 'completed')) s.status = 'completed';
    }
    await this.persist();
  }
  async tickSession(s) {
    for (const job of s.segments.filter(j => !terminal(j.status))) {
      const p = this.state.providers.find(p => p.id === job.providerId);
      if (!p) { job.status = 'failed'; continue; }
      this.account(p, job);
      if (!job.accepted && s.status !== 'stopping') await this.ensureStarted(s, job, p);
      if (terminal(job.status)) continue;
      try {
        const command = s.status === 'stopping' || job.stopRequested || p.usedSeconds >= p.budgetSeconds ? 'stop' : 'poll';
        this.merge(job, await this.adapter[command](p, job.id));
        job.pollFailures = 0;
      } catch (error) {
        job.error = clampError(error); job.pollFailures = (job.pollFailures || 0) + 1;
        // Two failed probes trigger failover, but the remote lease can still be alive.
        if (job.pollFailures >= 2) {
          job.status = 'interrupted'; job.endedAt = this.now(); s.excluded.push(p.id);
          this.event(s, 'interruption', `${p.name} became unreachable. Its last segment may be incomplete; any gap will remain visible.`);
          // The recorder self-stops when renewals cease. Reconcile its final file later.
        }
      }
      this.account(p, job);
      if (job.status === 'starting' && this.now() - job.requestedAt > 45000) {
        job.status = 'stopping'; job.stopRequested = true; job.error = 'Recorder did not confirm media before the startup deadline.';
      }
      if (job.error && ['stopping', 'failed'].includes(job.status) && !job.meetingEnded && !s.excluded.includes(p.id)) s.excluded.push(p.id);
      if (job.status === 'failed' && !s.excluded.includes(p.id)) {
        s.excluded.push(p.id); this.event(s, 'failure', `${p.name}: ${job.error || 'Recording failed.'}`);
      }
    }
    // Recover final metadata from an interrupted worker without reviving its capture lease.
    for (const job of s.segments.filter(j => j.status === 'interrupted' && this.now() - (j.reconciledAt || 0) > 30000)) {
      job.reconciledAt = this.now(); job.stopRequested = true;
      const p = this.state.providers.find(p => p.id === job.providerId);
      try { this.merge(job, await this.adapter.stop(p, job.id)); } catch { /* keep explicit unknown segment */ }
    }
    if (s.segments.some(j => j.meetingEnded)) s.status = 'stopping';
    if (s.status === 'stopping') {
      if (s.segments.every(j => terminal(j.status))) { s.status = s.segments.some(j => j.status !== 'completed') ? 'failed' : 'completed'; s.endedAt = this.now(); }
      await this.persist(); return;
    }
    const live = s.segments.filter(j => j.status === 'recording' && !j.stopRequested);
    const starting = s.segments.some(j => j.status === 'starting');
    const newest = live.at(-1);
    if (live.length > 1) {
      // Only retire the primary after the backup reports that media is being captured.
      for (const old of live.slice(0, -1)) {
        old.stopRequested = true;
        const p = this.state.providers.find(p => p.id === old.providerId);
        try { this.merge(old, await this.adapter.stop(p, old.id)); } catch { /* next tick retries */ }
      }
      this.event(s, 'handoff', `${newest.providerName} is recording. Previous segment is saving to Drive.`);
    }
    if (newest) {
      s.status = starting ? 'switching' : 'recording';
      const p = this.state.providers.find(p => p.id === newest.providerId);
      const left = Math.min(newest.limitSeconds - (this.now() - newest.startedAt) / 1000, p.budgetSeconds - p.usedSeconds);
      if (left <= 30 && !starting) await this.launch(s, p.budgetSeconds - p.usedSeconds > 75 ? p : undefined);
    } else if (!starting) await this.launch(s);
    await this.persist();
  }
}

export function coverage(segments) {
  const intervals = segments.filter(j => j.driveId && Number.isFinite(j.startedAt) && Number.isFinite(j.lastMediaAt))
    .map(j => [j.startedAt, j.lastMediaAt]).sort((a, b) => a[0] - b[0]);
  const gaps = []; let end;
  for (const [start, nextEnd] of intervals) {
    if (end !== undefined && start > end + 1000) gaps.push({ from: end, to: start });
    end = Math.max(end || 0, nextEnd);
  }
  return gaps;
}
