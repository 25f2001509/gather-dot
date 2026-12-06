import { describe, it, expect } from 'vitest';
import { Coordinator, coverage } from '../../cloud/coordinator.mjs';
function fixture() {
  let time = 1_800_000_000_000;
  const state: any = { providers: [], sessions: [] }, remote = new Map<string, any>(), calls: any[] = [];
  const broken = new Set<string>();
  const adapter = {
    health: async () => ({ protocol: 'gather-recorder/1', driveReady: true }),
    start: async (p: any, id: string, input: any) => {
      calls.push(['start', p.id, id]);
      if (broken.has(p.id)) throw Object.assign(new Error('Quota exhausted'), { definitive: true });
      if (!remote.has(id)) remote.set(id, { id, status: 'starting', input });
      return remote.get(id);
    },
    poll: async (p: any, id: string) => {
      if (broken.has(p.id)) throw new Error('Network down');
      const j = remote.get(id); if (!j) throw new Error('Job missing');
      if (j.status === 'recording') j.lastMediaAt = time;
      return { ...j };
    },
    stop: async (p: any, id: string) => {
      calls.push(['stop', p.id, id]);
      if (broken.has(p.id)) throw new Error('Network down');
      const j = remote.get(id); if (!j) throw new Error('Job missing');
      Object.assign(j, { status: 'completed', endedAt: time, lastMediaAt: time, driveId: `file-${id}`, driveUrl: 'https://drive.google.com/file/d/test/view' });
      return { ...j };
    },
  };
  const engine = new Coordinator(state, adapter, async () => {}, () => time);
  async function provider(name: string, minutes = 1) {
    await engine.addProvider({ name, endpoint: `https://${name}.example.com`, token: 'a'.repeat(32), budgetMinutes: minutes });
    const p = state.providers.at(-1); await engine.check(p.id); return p;
  }
  const start = () => engine.start({ id: 'session-123', meetingId: 'meeting-123', title: 'Team meeting', recorderToken: 'grant'.repeat(8) });
  const ready = (s: any) => { const j = remote.get(s.segments.at(-1).id); Object.assign(j, { status: 'recording', startedAt: time, lastMediaAt: time }); };
  return { engine, state, remote, calls, broken, adapter, provider, start, ready, advance: (ms: number) => { time += ms; }, now: () => time };
}
describe('cloud recording coordinator', () => {
  it('waits for backup media before stopping the primary at its allowance boundary', async () => {
    const f = fixture(), first = await f.provider('primary'), second = await f.provider('backup');
    const s = await f.start(); f.ready(s); await f.engine.tick();
    f.advance(31000); await f.engine.tick();
    expect(s.segments).toHaveLength(2); expect(s.segments[1].providerId).toBe(second.id);
    expect(f.calls.filter(c => c[0] === 'stop')).toHaveLength(0);
    f.advance(2000); f.ready(s); await f.engine.tick();
    expect(f.calls.some(c => c[0] === 'stop' && c[1] === first.id)).toBe(true);
    expect(s.status).toBe('recording');
    expect(first.usedSeconds).toBeGreaterThanOrEqual(33);
  });
  it('uses a third provider when the backup refuses a start', async () => {
    const f = fixture(); await f.provider('primary'); const b = await f.provider('backup'); const c = await f.provider('third');
    const s = await f.start(); f.ready(s); await f.engine.tick(); f.broken.add(b.id);
    f.advance(31000); await f.engine.tick(); await f.engine.tick();
    expect(s.segments.at(-1).providerId).toBe(c.id);
    expect(s.segments[0].status).toBe('recording');
  });
  it('fails over after repeated network failures and keeps the interrupted segment explicit', async () => {
    const f = fixture(); const a = await f.provider('primary'); const b = await f.provider('backup');
    const s = await f.start(); f.ready(s); await f.engine.tick(); f.broken.add(a.id);
    f.advance(4000); await f.engine.tick(); f.advance(4000); await f.engine.tick();
    expect(s.segments[0].status).toBe('interrupted'); expect(s.segments[1].providerId).toBe(b.id);
    expect(s.events.some((e: any) => e.type === 'interruption')).toBe(true);
  });
  it('retries an ambiguous start using the same job id after a coordinator restart', async () => {
    const f = fixture(); await f.provider('primary');
    const original = f.adapter.start;
    f.adapter.start = async (p, id, input) => { await original(p, id, input); throw new Error('Response lost'); };
    const s = await f.start(); expect(f.remote.size).toBe(1);
    f.adapter.start = original;
    const recovered = new Coordinator(JSON.parse(JSON.stringify(f.state)), f.adapter, async () => {}, f.now);
    await recovered.tick();
    expect(f.remote.size).toBe(1); expect(f.calls[0][2]).toBe(f.calls[1][2]);
    expect(s.segments).toHaveLength(1);
  });
  it('returns the original session on start retry and does not leak provider credentials', async () => {
    const f = fixture(); await f.provider('primary'); const s = await f.start();
    expect((await f.start()).id).toBe(s.id); expect(f.remote.size).toBe(1);
    expect(f.engine.providers()[0]).not.toHaveProperty('token');
  });
  it('does not restart recording after an explicit stop, including a pending backup', async () => {
    const f = fixture(); await f.provider('primary'); await f.provider('backup');
    const s = await f.start(); f.ready(s); await f.engine.tick(); f.advance(31000); await f.engine.tick();
    await f.engine.stop(s.id); const count = f.remote.size;
    f.advance(60000); await f.engine.tick(); expect(f.remote.size).toBe(count); expect(s.status).toBe('completed');
  });
  it('exhausts the final provider cleanly without repeatedly creating failed jobs', async () => {
    const f = fixture(); await f.provider('primary'); const s = await f.start(); f.ready(s); await f.engine.tick();
    f.advance(61000); await f.engine.tick(); await f.engine.tick(); await f.engine.tick();
    expect(f.remote.size).toBe(1); expect(s.status).toBe('completed');
  });
  it('rotates files on the current healthy provider while enough allowance remains', async () => {
    const f = fixture(); const a = await f.provider('primary', 20); await f.provider('backup', 20);
    const s = await f.start(); f.ready(s); await f.engine.tick(); f.advance(271000); await f.engine.tick();
    expect(s.segments[1].providerId).toBe(a.id); expect(s.segments[1].limitSeconds).toBeLessThanOrEqual(300);
  });
  it('ends without launching another provider when the meeting ends', async () => {
    const f = fixture(); await f.provider('primary'); await f.provider('backup'); const s = await f.start();
    Object.assign(f.remote.get(s.segments[0].id), { status: 'completed', meetingEnded: true });
    await f.engine.tick(); expect(f.remote.size).toBe(1); expect(s.status).toBe('completed');
  });
  it('does not reset budgets implicitly or permit mutation during recording', async () => {
    const f = fixture(); const a = await f.provider('primary'); await f.start();
    await expect(f.engine.changeProvider(a.id, 'budget', 50)).rejects.toThrow('Stop cloud recording');
    await f.engine.stop('session-123'); await f.engine.changeProvider(a.id, 'budget', 50);
    expect(a.usedSeconds).toBe(0); expect(a.budgetSeconds).toBe(3000);
  });
  it('reports real gaps in saved files without counting failed media as coverage', () => {
    expect(coverage([{ startedAt: 1000, lastMediaAt: 9000, driveId: 'a' }, { startedAt: 8000, lastMediaAt: 12000, driveId: 'b' },
      { startedAt: 11000, lastMediaAt: 20000 }, { startedAt: 18000, lastMediaAt: 24000, driveId: 'c' }])).toEqual([{ from: 12000, to: 18000 }]);
  });
});
