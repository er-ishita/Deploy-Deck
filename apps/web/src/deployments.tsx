import { useEffect, useRef, useState } from 'react';
import { Cpu, MemoryStick, RefreshCw, Rocket } from 'lucide-react';
import { api } from './api';

type Release = {
  id: string; source: string; branch: string; commitSha: string; createdAt: string;
  status: 'QUEUED' | 'BUILDING' | 'STARTING' | 'RUNNING' | 'STOPPED' | 'FAILED';
  stopRequested: boolean; runtime: string; buildLog: string; runtimeLog: string;
  readyAt: string | null; checkedAt: string | null; failures: number; rollbackOf: string | null;
  sampledAt: string | null; cpuPercent: number | null; memoryMiB: number | null;
};

function Resources({ live }: { live: Release }) {
  if (!live.sampledAt || live.cpuPercent === null || live.memoryMiB === null) return <p>Waiting for container metrics...</p>;
  if (Date.now() - Date.parse(live.sampledAt) > 30000) return <p>Metrics unavailable. Last sample: {new Date(live.sampledAt).toLocaleString()}</p>;
  return <div className="resources">
    <div><Cpu size={16} />CPU<strong>{live.cpuPercent.toFixed(2)}%</strong>
      <progress aria-label="CPU usage, percent of one core" max={50} value={live.cpuPercent} />0.5 core limit</div>
    <div><MemoryStick size={16} />Memory<strong>{live.memoryMiB.toFixed(1)} MiB</strong>
      <progress aria-label="Memory usage in MiB" max={256} value={live.memoryMiB} />256 MiB limit</div>
  </div>;
}

function Logs({ release }: { release: Release }) {
  const [query, search] = useState('');
  const [paused, pause] = useState<Release>();
  const [tab, choose] = useState<'runtimeLog' | 'buildLog'>();
  const current = paused ?? release;
  const selected = tab ?? (current.status === 'RUNNING' ? 'runtimeLog' : 'buildLog');
  const output = current[selected].split('\n').filter(line => line.toLowerCase().includes(query.toLowerCase())).join('\n');
  const tail = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (tail.current && !paused && !query) tail.current.scrollTop = tail.current.scrollHeight;
  }, [output, paused, query]);
  return <div className="logs">
    <div className="row">
      <button aria-pressed={selected === 'buildLog'} onClick={() => choose('buildLog')}>Build log</button>
      <button aria-pressed={selected === 'runtimeLog'} onClick={() => choose('runtimeLog')}>Runtime log</button>
      <button onClick={() => pause(paused ? undefined : release)}>{paused ? 'Resume' : 'Pause'}</button>
    </div>
    <input type="search" aria-label="Filter log lines" placeholder="Filter log lines" value={query} onChange={event => search(event.target.value)} />
    <pre ref={tail} tabIndex={0}>{output || (query ? 'No matching lines.' : 'No output yet.')}</pre>
  </div>;
}

export function Deployments({ path, canEdit, connected }: { path: string; canEdit: boolean; connected: boolean }) {
  const [history, setHistory] = useState<Release[]>([]);
  const [runtime, setRuntime] = useState('static');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [revision, reload] = useState(0);
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState('Connecting');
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
    setConnection('Connecting');
    const stream = new EventSource(`/api/${path}/stream`);
    stream.onmessage = event => {
      const { ids, changed }: { ids: string[]; changed: Release[] } = JSON.parse(event.data);
      setHistory(previous => {
        const records = new Map([...previous, ...changed].map(item => [item.id, item]));
        return ids.map(id => records.get(id)).filter(item => item !== undefined);
      });
      setConnection('Live');
      setReady(true);
    };
    stream.onerror = () => {
      stream.close();
      if (closed) return;
      setConnection('Polling');
      void load();
    };
    return () => { closed = true; stream.close(); clearTimeout(timer); };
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
      <button aria-label="Refresh deployments" disabled={pending} onClick={() => { setError(''); reload(count => count + 1); }}><span className="pill" data-state={connection}>{connection}</span><RefreshCw size={16} /></button>
    </div>
    {live && <div className="row between">
      <a target="_blank" rel="noopener noreferrer" href={`http://${live.id}.localhost:5187`}>Open app / {live.commitSha.slice(0, 8)}</a>
      {canEdit && <button className="danger" disabled={!ready || pending} onClick={() => submit(live.id)}>Stop container</button>}
    </div>}
    {live && <p>{!live.checkedAt || Date.now() - Date.parse(live.checkedAt) > 30000 ? 'Health unknown' :
      live.failures ? `HTTP check failed (${live.failures}/3)` : 'Healthy'}
      {live.checkedAt && ` / Checked ${new Date(live.checkedAt).toLocaleTimeString()}`}</p>}
    {live && <Resources live={live} />}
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
    <h4>Deployment history</h4>
    {ready && !history.length && <p>No deployments in this environment yet.</p>}
    {history.map(item => <details key={item.id} open={item === (candidate ?? history[0])}>
      <summary><strong>{item.status === 'RUNNING' && item.stopRequested ? 'STOPPING' : item.status}</strong> / {item.commitSha.slice(0, 8)} / {item.runtime}{item.rollbackOf && ' / rollback'}</summary>
      <p>{item.source} / {item.branch}<br />{new Date(item.createdAt).toLocaleString()}</p>
      <code>{item.source}@{item.commitSha}:{item.runtime}</code>
      {canEdit && item.readyAt && ['FAILED', 'STOPPED'].includes(item.status) && <button disabled={!!candidate || pending || !ready} onClick={() => {
        if (confirm('Rebuild this revision with its original environment values and replace the live app once healthy?')) void submit(item.id, 'rollback');
      }}>Roll back to this release</button>}
      <Logs release={item} />
    </details>)}
  </div>;
}
