import { useEffect, useState } from 'react';
import { Cloud, Plus, ChevronUp, ChevronDown, Trash2, LoaderCircle, ExternalLink, ShieldCheck, Download, RefreshCw } from 'lucide-react';
import { cloud, cloudTerminal, type CloudStatus, type CloudSession, type CloudProvider } from '../lib/cloud';
import { Modal } from './ui';

function useCloud() {
  const [data, setData] = useState<CloudStatus | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function refresh() { if (cloud.connected) setData(await cloud.status()); }
  async function run(task: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await task(); await refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => {
    void refresh().catch(e => setError(e.message));
    const timer = setInterval(() => { void refresh().catch(e => setError(e.message)); }, 5000);
    return () => clearInterval(timer);
  }, []);
  return { data, setData, error, busy, run };
}
function SessionList({ sessions }: { sessions: CloudSession[] }) {
  function manifest(s: CloudSession) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `gather-${s.id}-timeline.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="cloud-session-list">{[...sessions].reverse().map(s => <details className="cloud-session" key={s.id}>
    <summary><span><strong>{s.title}</strong><small>{new Date(s.createdAt).toLocaleString()} · {s.segments.length} segments</small></span><span className={`cloud-state state-${s.status}`}>{s.status}</span></summary>
    {s.segments.map((part, i) => <div className="cloud-segment" key={part.id}>
      <span><strong>Part {i + 1} · {part.providerName}</strong><small>{part.startedAt ? new Date(part.startedAt).toLocaleTimeString() : 'Waiting for media'}{part.lastMediaAt ? ` – ${new Date(part.lastMediaAt).toLocaleTimeString()}` : ''} · {part.status}</small>{part.error && <small className="cloud-error">{part.error}</small>}</span>
      {part.driveUrl && /^https:\/\/drive\.google\.com\//.test(part.driveUrl) && <a className="button secondary small" href={part.driveUrl} target="_blank" rel="noreferrer">Open in Drive <ExternalLink size={15} /></a>}
    </div>)}
    {s.gaps.length > 0 && <p className="cloud-warning">Gaps between saved segments: {s.gaps.map(g => `${new Date(g.from).toLocaleTimeString()}–${new Date(g.to).toLocaleTimeString()} (${Math.ceil((g.to - g.from) / 1000)}s)`).join(', ')}.</p>}
    {s.segments.some(p => ['failed', 'interrupted'].includes(p.status) || (p.status === 'completed' && !p.driveUrl)) && <p className="cloud-warning">Some media is unavailable. The saved segments do not cover the whole recording.</p>}
    <ol className="cloud-events">{s.events.map((e, i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time> {e.message}</li>)}</ol>
    <button className="text-button" onClick={() => manifest(s)}><Download size={15} /> Download recording timeline</button>
  </details>)}</div>;
}
export function CloudLibrary() {
  const { data, error } = useCloud();
  if (!cloud.savedEndpoint) return null;
  return <section className="settings-card cloud-library"><div className="settings-card-heading"><span className="stat-icon lavender"><Cloud size={22} /></span><div><h2>Cloud recordings</h2><p>Timestamped segments saved by your recording providers.</p></div></div>
    {!cloud.connected ? <p>Connect your cloud coordinator in Settings to view recordings saved on your servers.</p> : <>{error && <p className="cloud-error" role="alert">{error}</p>}{data?.sessions.length ? <SessionList sessions={data.sessions} /> : <p>Your cloud recordings will appear here.</p>}</>}
  </section>;
}
export function CloudSettings() {
  const { data, setData, error, busy, run } = useCloud();
  const [endpoint, setEndpoint] = useState(cloud.savedEndpoint), [key, setKey] = useState(''), [preferred, setPreferred] = useState(cloud.preferred);
  const [adding, setAdding] = useState(false), [budget, setBudget] = useState<CloudProvider | null>(null);
  const [name, setName] = useState(''), [providerUrl, setProviderUrl] = useState(''), [token, setToken] = useState(''), [minutes, setMinutes] = useState('100');
  const locked = busy || !!data?.sessions.some(s => !cloudTerminal(s.status));
  return <section className="settings-card cloud-settings">
    <div className="settings-card-heading"><span className="stat-icon lavender"><Cloud size={23} /></span><div><h2>Cloud recording & failover</h2><p>One meeting. Multiple recording providers. Your Google Drive.</p></div><span className={`connection-badge ${cloud.connected ? 'is-connected' : ''}`}><span />{cloud.connected ? 'Server connected' : 'Setup required'}</span></div>
    <p className="cloud-intro">Put your providers in priority order. Gather starts the next recorder before the current allowance runs out and waits for it to capture media before switching.</p>
    {!cloud.connected ? <form className="cloud-connect-form" onSubmit={e => { e.preventDefault(); void run(async () => { await cloud.connect(endpoint.trim(), key.trim()); setKey(''); }); }}>
      <label>Cloud coordinator URL<input type="url" required placeholder="https://cloud.your-domain.com" value={endpoint} onChange={e => setEndpoint(e.target.value)} /></label>
      <label>Coordinator access key<input type="password" required minLength={24} autoComplete="off" value={key} onChange={e => setKey(e.target.value)} placeholder="Stored in memory for this tab" /></label>
      <button className="button primary" disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />}Connect cloud server</button>
    </form> : <div className="cloud-connected-row"><span><ShieldCheck size={17} /> {endpoint}</span><button className="text-button" disabled={locked} onClick={() => { cloud.disconnect(); setData(null); }}>Disconnect</button></div>}
    {error && <p className="cloud-error" role="alert">{error}</p>}
    <div className="cloud-provider-heading"><h3>Recording providers</h3><button className="button secondary small" disabled={!cloud.connected || locked} onClick={() => { setMinutes('100'); setAdding(true); }}><Plus size={16} />Add provider</button></div>
    {data?.providers.length ? <div className="cloud-provider-list">{data.providers.map((p, i) => <article className="cloud-provider" key={p.id}>
      <div className="cloud-provider-main"><span className="cloud-priority">{i + 1}</span><div><strong>{p.name}</strong><small>{p.endpoint}</small></div><span className={`cloud-state state-${p.health}`}>{!p.enabled ? 'Disabled' : p.health === 'ready' ? 'Verified' : p.health === 'error' ? 'Unavailable' : 'Unchecked'}</span></div>
      <div className="cloud-budget"><progress max={p.budgetSeconds || 1} value={Math.min(p.usedSeconds, p.budgetSeconds)} /><span>{(p.remainingSeconds / 60).toFixed(1)} min remaining of {(p.budgetSeconds / 60).toFixed(0)}</span></div>
      {p.error && <p className="cloud-error">{p.error}</p>}
      <div className="cloud-provider-actions"><button className="text-button" disabled={busy} onClick={() => void run(() => cloud.check(p.id))}><RefreshCw size={14} />Check connection</button><button className="text-button" disabled={locked} onClick={() => { setBudget(p); setMinutes(String(Math.floor(p.remainingSeconds / 60))); }}>Set remaining allowance</button><button className="text-button" disabled={locked} onClick={() => void run(() => cloud.change(p.id, 'enabled', !p.enabled))}>{p.enabled ? 'Disable' : 'Enable'}</button><span className="cloud-order"><button aria-label={`Move ${p.name} up`} disabled={locked || i === 0} onClick={() => void run(() => cloud.change(p.id, 'move', 'up'))}><ChevronUp size={18} /></button><button aria-label={`Move ${p.name} down`} disabled={locked || i === data.providers.length - 1} onClick={() => void run(() => cloud.change(p.id, 'move', 'down'))}><ChevronDown size={18} /></button><button aria-label={`Remove ${p.name}`} disabled={locked} onClick={() => void run(() => cloud.change(p.id, 'remove'))}><Trash2 size={16} /></button></span></div>
    </article>)}</div> : <div className="cloud-empty"><Cloud size={26} /><strong>Your backup starts here</strong><p>Connect a coordinator, then add at least two compatible recorder servers hosted on the platforms you choose.</p></div>}
    <p className="info-note">Allowances are budgets you enter from your providers’ dashboards. Gather subtracts the usage it observes; it cannot see other apps’ usage or a provider’s billing reset. Update the allowance when it renews. Free hosting and uninterrupted recording are not guaranteed.</p>
    <label className="cloud-toggle"><input type="checkbox" checked={preferred} onChange={e => { setPreferred(e.target.checked); cloud.setPreferred(e.target.checked); }} /><span><strong>Prefer cloud recording for Drive destinations</strong><small>Drive only uses server recording. Both also records a local copy in this browser.</small></span></label>
    <details className="setup-guide"><summary>Set up your recording servers</summary><ol><li>Deploy the coordinator and the included Gather recorder service on servers that can run Node.js and Chromium. Each recorder can be hosted on a different platform.</li><li>Give each recorder server access to your Google Drive folder using server OAuth credentials. Browser Google sign-in is separate.</li><li>Add each recorder’s HTTPS endpoint and access key above. Check its connection, set its available allowance, then arrange the priority.</li><li>Use Cloud recording in a meeting you host. Saved segments appear in the cloud library with a timeline and any gaps.</li></ol><p>The source project includes Dockerfiles and a complete setup guide at <code>cloud/README.md</code>. Cloudflare Workers alone cannot run this Chromium recorder. Services such as RealtimeKit need an adapter and access to this meeting’s media; pasting their API URL here will not work.</p><p>The current meeting uses peer-to-peer media. A cloud recorder joins as a visible participant and adds live call traffic, briefly two participants during handoff. Recording files upload from the server to Drive, without a file upload from your device.</p></details>
    {!!data?.sessions.length && <><h3 className="cloud-history-heading">Recent cloud recordings</h3>{data.sessions.filter(s => !cloudTerminal(s.status)).map(s => <div className="cloud-active-row" key={s.id}><span>{s.title} · {s.status}</span><button className="button secondary small" disabled={busy} onClick={() => void run(() => cloud.stop(s.id))}>Stop cloud recording</button></div>)}<SessionList sessions={data.sessions} /></>}
    {(adding || budget) && <Modal title={budget ? `Allowance for ${budget.name}` : 'Add recording provider'} onClose={() => { setAdding(false); setBudget(null); }}><form className="cloud-provider-form" onSubmit={e => { e.preventDefault(); void run(async () => { if (budget) await cloud.change(budget.id, 'budget', Number(minutes)); else await cloud.addProvider({ name, endpoint: providerUrl, token, budgetMinutes: Number(minutes) }); setAdding(false); setBudget(null); setToken(''); setName(''); setProviderUrl(''); }); }}>
      {!budget && <><label>Provider name<input required maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="Primary recorder · platform name" /></label><label>Recorder endpoint<input type="url" required value={providerUrl} onChange={e => setProviderUrl(e.target.value)} placeholder="https://recorder.your-domain.com" /></label><label>Recorder access key<input type="password" required minLength={24} value={token} autoComplete="off" onChange={e => setToken(e.target.value)} /></label></>}
      <label>Available recording minutes<input type="number" min={budget ? 0 : 1} max={525600} step="1" required value={minutes} onChange={e => setMinutes(e.target.value)} /></label><p className="info-note">Enter the unused allowance from this platform. Server credentials are saved in encrypted coordinator storage.</p>{error && <p className="cloud-error">{error}</p>}<div className="modal-actions"><button type="button" className="button secondary" onClick={() => { setAdding(false); setBudget(null); }}>Cancel</button><button className="button primary" disabled={busy}>{busy && <LoaderCircle size={16} className="spin" />}{budget ? 'Update allowance' : 'Add provider'}</button></div>
    </form></Modal>}
  </section>;
}
