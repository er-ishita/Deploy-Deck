import { useEffect, useState } from 'react';
import { RefreshCw, Rocket } from 'lucide-react';
import { api } from './api';

type Release = {
  id: string; source: string; branch: string; commitSha: string; createdAt: string;
  status: 'QUEUED' | 'BUILDING' | 'STARTING' | 'RUNNING' | 'STOPPED' | 'FAILED';
  stopRequested: boolean; runtime: string; buildLog: string; runtimeLog: string;
  readyAt: string | null; checkedAt: string | null; failures: number; rollbackOf: string | null;
};

export function Deployments({ path, canEdit, connected }: { path: string; canEdit: boolean; connected: boolean }) {
  const [history, setHistory] = useState<Release[]>([]);
  const [runtime, setRuntime] = useState('static');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [revision, reload] = useState(0);
  const [ready, setReady] = useState(false);
  const candidate = history.find(item => ['QUEUED', 'BUILDING', 'STARTING'].includes(item.status));
  const live = history.find(item => item.status === 'RUNNING' && !item.stopRequested);

  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const records: Release[] = await api(path);
        if (closed) return;
        setHistory(records);
        setReady(true);
        setError('');
        timer = setTimeout(load, records.some(item => !['FAILED', 'STOPPED'].includes(item.status)) ? 5000 : 15000);
      } catch (reason) {
        if (closed) return;
        setError(reason instanceof Error ? reason.message : 'Cannot load deployment history.');
        timer = setTimeout(load, 15000);
      }
    }
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [path, revision]);

  async function submit(id?: string, operation = 'stop') {
    setPending(true);
    setError('');
    try {
      if (id) await api(`${path}/${id}/${operation}`, {});
      else await api(path, { runtime });
      setReady(false);
      reload(count => count + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Deployment request failed.');
    } finally { setPending(false); }
  }

  return <div className="releases">
    <div className="row between"><h3><Rocket size={18} />Deployments</h3>
      <button aria-label="Refresh deployments" disabled={pending} onClick={() => reload(count => count + 1)}><RefreshCw size={16} /></button>
    </div>
    {live && <div className="row between">
      <a target="_blank" rel="noopener noreferrer" href={`http://${live.id}.localhost:5187`}>Open app / {live.commitSha.slice(0, 8)}</a>
      {canEdit && <button className="danger" disabled={!ready || pending} onClick={() => submit(live.id)}>Stop container</button>}
    </div>}
    {live && <p>{!live.checkedAt || Date.now() - Date.parse(live.checkedAt) > 30000 ? 'Health unknown' :
      live.failures ? `HTTP check failed (${live.failures}/3)` : 'Healthy'}
      {live.checkedAt && ` ? Checked ${new Date(live.checkedAt).toLocaleTimeString()}`}</p>}
    {canEdit && !candidate && connected && <>
      <label htmlFor="runtime">Runtime</label>
      <select id="runtime" value={runtime} onChange={event => setRuntime(event.target.value)}>
        <option value="static">Static / index.html</option><option value="node">Node.js / server.js</option>
      </select>
      <p>Only the root entry file is packaged. The operator must approve the exact commit and runtime.</p>
      <button className="solid" disabled={pending || !ready} onClick={() => submit()}>{pending ? 'Queuing...' : 'Deploy'}</button>
    </>}
    {!connected && !candidate && <p>Connect a repository to deploy.</p>}
    {error && <p role="alert">{error}</p>}
    {canEdit && candidate?.status === 'QUEUED' && <button className="danger" disabled={!ready || pending} onClick={() => submit(candidate.id)}>Cancel deployment</button>}
    {history.map(item => <details key={item.id} open={item === (candidate ?? live)}>
      <summary><strong>{item.status === 'RUNNING' && item.stopRequested ? 'STOPPING' : item.status}</strong> / {item.commitSha.slice(0, 8)} / {item.runtime}{item.rollbackOf && ' / rollback'}</summary>
      <p>{item.source} / {item.branch}<br />{new Date(item.createdAt).toLocaleString()}</p>
      <code>{item.source}@{item.commitSha}:{item.runtime}</code>
      {canEdit && item.readyAt && ['FAILED', 'STOPPED'].includes(item.status) && <button disabled={!!candidate || pending || !ready} onClick={() => {
        if (confirm('Rebuild this revision with its original environment values and replace the live app once healthy?')) void submit(item.id, 'rollback');
      }}>Roll back to this release</button>}
      <h4>Build log</h4><pre>{item.buildLog || 'No output yet.'}</pre>
      <h4>Runtime log</h4><pre>{item.runtimeLog || 'No output yet.'}</pre>
    </details>)}
  </div>;
}
