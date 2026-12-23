import { useState, type FormEvent } from 'react';
import { Box, ChevronRight, GitBranch, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api } from './api';
import { Deployments, RuntimeOptions } from './deployments';
import { Overview } from './overview';
import { Hosting, type Settings } from './hosting';

type Environment = Settings & { id: string; name: string; pushRuntime: string | null; variables: { key: string }[] };
type Repository = { owner: string; name: string; branch: string };
export type Project = { id: string; name: string; repository: Repository | null; environments: Environment[] };
type Props = {
  linkedMode: boolean; login?: string | null;
  projects: Project[]; role: string; base: string; busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  update: (projects: Project[]) => void;
};
type Change = (method: string, path: string, body?: object, done?: (id: string) => void) => void;

function NameForm({ label, initial, save }: { label: string; initial?: string; save: (name: string) => void }) {
  return <form className="row" onSubmit={event => {
    event.preventDefault();
    save(String(new FormData(event.currentTarget).get('name')).trim());
  }}>
    <input name="name" aria-label={label + ' name'} placeholder="Name" defaultValue={initial} maxLength={63} required />
    <button className="solid">{label}</button>
  </form>;
}

export function Projects({ projects, role, base, busy, perform, update, linkedMode, login }: Props) {
  const [selected, select] = useState('');
  const [creating, create] = useState(false);
  const [environmentId, setEnvironmentId] = useState('');
  const [renaming, rename] = useState(false);
  const project = projects.find(item => item.id === selected);
  const canEdit = role !== 'VIEWER';
  const owner = role === 'OWNER';
  const change: Change = (method, path, body, done) => void perform(async () => {
    const result = await api(path, body, method);
    update(await api(base));
    done?.(result?.id);
  });
  const path = `${base}/${selected}`;
  function open(id: string, environment = '') {
    select(id);
    setEnvironmentId(environment);
    rename(false);
  }
  return <fieldset className="projects" disabled={busy} aria-busy={busy}>
    <Overview base={base} count={projects.length} expanded={!project} open={open}>
    {!project ? <>
      <div className="row between"><h2>Projects</h2>
        {canEdit && <button className="solid" onClick={() => create(!creating)}><Plus size={17} />{creating ? 'Cancel' : 'New project'}</button>}
      </div>
      {creating && <NameForm label="Create project" save={name => change('POST', base, { name }, id => { create(false); open(id); })} />}
      {projects.map(item => <button className="project" key={item.id} onClick={() => open(item.id)}>
        <Box /><span>{item.name}<span>{item.repository ? `${item.repository.owner}/${item.repository.name} / ${item.repository.branch}` : 'No repository connected'}</span></span>
        <span>{item.environments.length} environments</span><ChevronRight />
      </button>)}
      {!projects.length && !creating && <article><Box size={36} /><h3>No projects yet</h3>
        <p>{canEdit ? 'Create a project to connect a repository and configure environments.' : 'Your workspace has no projects.'}</p></article>}
    </> : <>
      <button onClick={() => { select(''); rename(false); }}>All projects</button>
      <div className="row"><h2>{project.name}</h2>{canEdit && <button onClick={() => rename(!renaming)}>{renaming ? 'Cancel' : 'Rename'}</button>}</div>
      {renaming && <NameForm label="Save name" initial={project.name} save={name => change('PATCH', path, { name }, () => rename(false))} />}
      <div className="panels" key={project.id}>
        <Source repository={project.repository} path={path} {...{ change, perform, canEdit, owner, linkedMode, login }} />
        <Environments environments={project.environments} selected={environmentId} select={setEnvironmentId} connected={!!project.repository && (!linkedMode || !!login)} path={`${path}/environments`} {...{ change, canEdit, owner, linkedMode }} />
      </div>
      {owner && <button className="danger" onClick={() => {
        if (confirm(`Delete ${project.name} and all its environments and variables permanently?`)) {
          change('DELETE', path, undefined, () => { select(''); rename(false); });
        }
      }}><Trash2 size={16} />Delete project</button>}
    </>}
    </Overview>
  </fieldset>;
}

type Panel = { path: string; change: Change; canEdit: boolean; owner: boolean; linkedMode: boolean };

function Source({ repository, path, change, perform, canEdit, owner, linkedMode, login }: Panel & { repository: Repository | null; perform: Props['perform']; login?: string | null }) {
  const [repos, setRepos] = useState<{ names: string[]; more: boolean; page: number }>();
  function browse(page: number) {
    void perform(async () => {
      setRepos({ ...await api(`github/repositories?page=${page}`), page });
      setSource(''); setList(undefined);
    });
  }
  const [source, setSource] = useState(repository ? `${repository.owner}/${repository.name}` : '');
  const [list, setList] = useState<{ branches: string[]; page: number; more: boolean }>();
  const [branch, setBranch] = useState('');
  const [user, name] = source.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/, '').split('/');
  function load(page: number) {
    void perform(async () => {
      const result = await api(`${path}/branches`, { owner: user, name, page });
      setList({ ...result, page });
      setBranch(result.branches.includes(repository?.branch) ? repository!.branch : result.branches[0] ?? '');
    });
  }
  return <div className="panel">
    <h3><GitBranch size={20} />GitHub repository</h3>
    <p>{repository ? `${repository.owner}/${repository.name} / ${repository.branch}` : 'Connect a public GitHub repository.'}</p>
    {canEdit && linkedMode && (login ? <>
      <div className="row"><button onClick={() => browse(1)}>Browse @{login} repositories</button>
        {repos && repos.page > 1 && <button onClick={() => browse(repos.page - 1)}>Previous repositories</button>}
        {repos?.more && <button onClick={() => browse(repos.page + 1)}>More repositories</button>}</div>
      {repos && <><label htmlFor="owned">Your public repositories</label>
        <select id="owned" value={source} onChange={event => { setSource(event.target.value); setList(undefined); }}>
          <option value="">{repos.names.length ? 'Select a repository' : 'No repositories found'}</option>
          {repos.names.map(repo => <option key={repo}>{repo}</option>)}
        </select><button disabled={!source} onClick={() => load(1)}>Load branches</button></>}
    </> : <p>Connect GitHub to choose one of your public repositories.</p>)}
    {canEdit && !linkedMode && <form onSubmit={event => { event.preventDefault(); load(1); }}>
      <label htmlFor="repo">Repository URL or owner/name</label>
      <input id="repo" value={source} required pattern="(https://github\.com/)?[a-zA-Z0-9\-]+/[a-zA-Z0-9_.\-]+/?" placeholder="octocat/Hello-World" onChange={event => { setSource(event.target.value); setList(undefined); }} />
      <button className="solid">Load branches</button>
    </form>}
    {list && <>
      {list.branches.length ? <><label htmlFor="branch">Branch</label>
        <select id="branch" value={branch} onChange={event => setBranch(event.target.value)}>{list.branches.map(item => <option key={item}>{item}</option>)}</select>
        <button className="solid" onClick={() => change('PUT', `${path}/repository`, { owner: user, name, branch, page: list.page }, () => setList(undefined))}>Save connection</button>
      </> : <p>No branches found.</p>}
      <div className="row">{list.page > 1 && <button onClick={() => load(list.page - 1)}>Previous</button>}
        {list.more && <button onClick={() => load(list.page + 1)}>Next branches</button>}</div>
    </>}
    {owner && repository && <button className="danger" onClick={() => {
      if (confirm('Disconnect this repository?')) change('DELETE', `${path}/repository`, undefined, () => { setSource(''); setList(undefined); });
    }}>Disconnect</button>}
  </div>;
}

function Environments({ environments, path, change, canEdit, owner, connected, selected, select, linkedMode }: Panel & {
  environments: Environment[]; connected: boolean; selected: string; select: (id: string) => void;
}) {
  const [adding, add] = useState(false);
  const current = environments.find(item => item.id === selected) ?? environments[0];
  const target = `${path}/${current?.id}`;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    if (current.variables.some(item => item.key === data.key) && !confirm(`Replace ${data.key} in ${current.name}?`)) return;
    change('PUT', `${target}/variables`, data, () => form.reset());
  }
  return <div className="panel">
    <div className="row between"><h3><KeyRound size={20} />Environments</h3>
      {canEdit && <button onClick={() => add(!adding)}>{adding ? 'Cancel' : 'Add environment'}</button>}
    </div>
    {adding && <NameForm label="Create environment" save={name => change('POST', path, { name }, id => { select(id); add(false); })} />}
    {current ? <>
      <label htmlFor="environment">Environment</label>
      <select id="environment" value={current.id} onChange={event => select(event.target.value)}>
        {environments.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
      {canEdit && <Hosting key={current.id} settings={current} save={value => change('PUT', `${target}/hosting`, value)} />}
      {connected && !linkedMode && <>
        <label htmlFor="push-runtime">Deploy on GitHub push</label>
        <select id="push-runtime" disabled={!canEdit} value={current.pushRuntime ?? 'off'}
          onChange={event => change('PUT', `${target}/deployments/push`, { runtime: event.target.value })}>
          <option value="off">Off</option><RuntimeOptions />
        </select>
      </>}
      <Deployments key={`deploy-${current.id}-${current.backendUrl}`} path={`${target}/deployments`} canEdit={canEdit} connected={connected} backendUrl={current.backendUrl} />
      <h3><KeyRound size={18} />Variables ({current.variables.length})</h3>
      <p>Values are encrypted and cannot be viewed after saving.</p>
      {current.variables.map(({ key }) => <div className="row between variable" key={key}><code>{key}</code>
        {owner && <button className="danger" aria-label={`Remove ${key}`} onClick={() => {
          if (confirm(`Delete ${key} from ${current.name}?`)) change('DELETE', `${target}/variables/${key}`);
        }}><Trash2 size={16} /></button>}</div>)}
      {canEdit && <form key={current.id} onSubmit={save}>
        <label htmlFor="key">Variable name</label>
        <input id="key" name="key" placeholder="API_TOKEN" pattern="[A-Za-z_][A-Za-z0-9_]{0,127}" required />
        <label htmlFor="value">New value</label>
        <input id="value" name="value" type="password" autoComplete="new-password" maxLength={16384} required />
        <button className="solid">Save variable</button>
      </form>}
      {owner && <button className="danger" onClick={() => {
        if (confirm(`Delete ${current.name} and all its variables?`)) change('DELETE', target, undefined, () => select(''));
      }}>Delete environment</button>}
    </> : <p>No environments configured.</p>}
  </div>;
}
