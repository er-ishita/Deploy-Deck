import { useEffect, useState, type ReactNode } from 'react';
import { Activity, AlertTriangle, Boxes, ChevronRight, CirclePlay, Clock, X } from 'lucide-react';
import { api } from './api';

type Item = {
  id: string; status: string; createdAt: string; commitSha: string; stopRequested: boolean;
  failures: number; checkedAt: string | null;
  environment: { id: string; name: string; projectId: string; project: { name: string } };
};
type Props = {
  base: string; count: number; expanded: boolean; children: ReactNode;
  open: (projectId: string, environment: string) => void;
};

function status(item: Item) {
  if (item.status !== 'RUNNING') return item.status;
  if (item.stopRequested) return 'STOPPING';
  if (!item.checkedAt || Date.now() - Date.parse(item.checkedAt) > 30000) return 'UNKNOWN';
  return item.failures ? 'DEGRADED' : 'HEALTHY';
}

export function Overview({ base, count, expanded, children, open }: Props) {
  const [overview, setOverview] = useState<{ active: Item[]; recent: Item[] }>();
  const [offline, setOffline] = useState(false);
  const [dismissed, dismiss] = useState<string[]>([]);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api(`${base}/overview`);
        if (closed) return;
        setOverview(result);
        setOffline(false);
      } catch { if (!closed) setOffline(true); }
      if (!closed) timer = setTimeout(load, 10000);
    }
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [base, count]);
  const failure = overview?.recent.find(item => item.status === 'FAILED' && !dismissed.includes(item.id));
  const healthy = overview?.active.filter(item => status(item) === 'HEALTHY').length;
  const building = overview?.active.filter(item => item.status !== 'RUNNING').length;
  return <>
    {offline && <p role="status">Activity unavailable. Retrying automatically.</p>}
    {failure && <div className="notice" role="alert">
      <AlertTriangle size={18} /><span>Deployment failed: <b>{failure.environment.project.name} / {failure.environment.name}</b> / {failure.commitSha.slice(0, 8)}</span>
      <button onClick={() => open(failure.environment.projectId, failure.environment.id)}>View history</button>
      <button aria-label="Dismiss failure" onClick={() => dismiss(items => [...items, failure.id])}><X size={17} /></button>
    </div>}
    {expanded && <div className="summary">
      <div><Boxes />Projects<strong>{count}</strong></div>
      <div><CirclePlay />Healthy apps<strong>{offline ? '-' : healthy ?? '-'}</strong></div>
      <div><Clock />In progress<strong>{offline ? '-' : building ?? '-'}</strong></div>
    </div>}
    {children}
    {expanded && !!overview?.recent.length && <div className="activity">
      <h2><Activity size={20} /> Recent deployments</h2>
      {overview.recent.map(item => <button key={item.id} onClick={() => open(item.environment.projectId, item.environment.id)}>
        <span className="pill" data-state={status(item)}>{status(item)}</span>
        <span>{item.environment.project.name} / {item.environment.name}</span>
        <code>{item.commitSha.slice(0, 8)}</code><time>{new Date(item.createdAt).toLocaleString()}</time><ChevronRight size={16} />
      </button>)}
    </div>}
  </>;
}
