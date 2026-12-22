import { useEffect, useState } from 'react';
import { RefreshCw, Rocket } from 'lucide-react';
import { api } from './api';

type Release = {
  id: string; source: string; branch: string; commitSha: string; createdAt: string;
  status: 'QUEUED' | 'BUILDING' | 'STARTING' | 'RUNNING' | 'STOPPED' | 'FAILED';
  stopRequested: boolean; port: number | null; runtime: string; buildLog: string; runtimeLog: string;
};

export function Deployments({ path, canEdit, connected }: { path: string; canEdit: boolean; connected: boolean }) {
  const [history, setHistory] = useState<Release[]>([]);
  const [runtime, setRuntime] = useState('static');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [revision, reload] = useState(0);
  const [ready, setReady] = useState(false);
  const active = history.find(item => !['FAILED', 'STOPPED'].includes(item.status));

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
        if (records.some(item => !['FAILED', 'STOPPED'].includes(item.status))) {
          timer = setTimeout(load, 5000);
        }
      } catch (reason) {
        if (closed) return;
        setError(reason instanceof Error ? reason.message : 'Cannot load deployment history.');
        timer = setTimeout(load, 15000);
      }
    }
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [path, revision]);

  async function submit(id?: string) {
    setPending(true);
    setError('');
    try {
      if (id) await api(`${path}/${id}/stop`, {});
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
    {canEdit && !active && connected && <>
      <label htmlFor="runtime">Runtime</label>
      <select id="runtime" value={runtime} onChange={event => setRuntime(event.target.value)}>
        <option value="static">Static / index.html</option><option value="node">Node.js / server.js</option>
      </select>
      <p>Only the root entry file is packaged. The operator must approve the exact commit and runtime.</p>
      <button className="solid" disabled={pending || !ready} onClick={() => submit()}>{pending ? 'Queuing...' : 'Deploy'}</button>
    </>}
    {!connected && !active && <p>Connect a repository to deploy.</p>}
    {error && <p role="alert">{error}</p>}
    {active && <div className="row between">
      {active.status === 'RUNNING' && active.port && <a target="_blank" rel="noopener noreferrer" href={`http://127.0.0.1:${active.port}`}>Open local app :{active.port}</a>}
      {canEdit && ['QUEUED', 'RUNNING'].includes(active.status) && <button className="danger" disabled={!ready || pending || active.stopRequested} onClick={() => submit(active.id)}>
        {active.stopRequested ? 'Stopping...' : active.status === 'QUEUED' ? 'Cancel deployment' : 'Stop container'}
      </button>}
    </div>}
    {history.map(item => <details key={item.id} open={item === active}>
      <summary><strong>{item.status}</strong> / {item.commitSha.slice(0, 8)} / {item.runtime}</summary>
      <p>{item.source} / {item.branch}<br />{new Date(item.createdAt).toLocaleString()}</p>
      <code>{item.source}@{item.commitSha}:{item.runtime}</code>
      <h4>Build log</h4><pre>{item.buildLog || 'No output yet.'}</pre>
      <h4>Runtime log</h4><pre>{item.runtimeLog || 'No output yet.'}</pre>
    </details>)}
  </div>;
}
