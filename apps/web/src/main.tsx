import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Eye, EyeOff, Layers, LockKeyhole, LogOut, Mail, Server } from 'lucide-react';
import { Projects, type Project } from './projects';
import { api } from './api';
import './style.css';

type Profile = { email: string; memberships: { role: string; organization: { id: string; name: string } }[] };

function Brand() {
  return <div className="brand"><Layers size={30} strokeWidth={2.5} />DeployDeck</div>;
}

function Stack() {
  return <svg className="stack" viewBox="0 0 500 360" fill="none" aria-hidden="true">
    <g stroke="#61948b" strokeDasharray="5 6">
      <path d="M10 50 490 290M10 290 490 50M10 140 420 345M80 345 490 140" />
      <path d="M100 110v150M400 110v150M250 35v290" />
    </g>
    {[140, 70, 0].map(offset => <g key={offset} transform={`translate(0 ${offset})`} stroke="#082f2e" strokeWidth="2" strokeLinejoin="round">
      <path fill="#1b5854" d="M100 102v23l150 75 150-75v-23L250 177Z" />
      <path fill="#0b3c39" d="M250 177v23l150-75v-23Z" />
      <path fill={offset === 0 ? '#85f5c4' : '#cee8da'} d="M100 102l150-75 150 75-150 75Z" />
      <path stroke="#83efba" strokeWidth="4" d="M120 123l5 2.5m6 3 5 2.5m6 3 5 2.5" />
      <path stroke="#649b91" d="M348 140v-9m6 6v-9m6 6v-9m6 6v-9m6 6v-9" />
    </g>)}
    <path d="M200 106l50-25 50 25m-50-24v44" stroke="#123d39" strokeWidth="10" strokeLinejoin="round" />
    {[60,440].map(pos => <circle key={pos} cx={pos} cy="165" r="5" fill="#8ef3bf" />)}
  </svg>;
}

function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [github, setGithub] = useState<{ required: boolean; configured: boolean; login: string | null }>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  async function refresh() {
    const account: Profile | null = await api('auth/me');
    const workspace = account?.memberships[0]?.organization;
    setGithub(account ? await api('github') : undefined);
    setProjects(workspace ? await api(`workspaces/${workspace.id}/projects`) : []);
    setProfile(account);
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Please try again.'); }
    finally { setBusy(false); }
  }

  useEffect(() => { void perform(async () => {
    if (location.pathname !== '/github/callback') return refresh();
    const params = new URLSearchParams(location.search);
    history.replaceState(null, '', '/');
    try {
      if (!params.get('code')) throw new Error('GitHub connection cancelled.');
      await api('github/callback', { state: params.get('state'), code: params.get('code') });
    } finally { await refresh(); }
  }); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void perform(async () => {
      await api(register ? 'auth/register' : 'auth/login', data);
      setVisible(false);
      await refresh();
    });
  }

  if (profile) {
    const membership = profile.memberships[0];
    return <main className="console">
      <header><Brand /><button disabled={busy} onClick={() => perform(async () => {
        await api('auth/logout', {}); setProfile(null); setRegister(false); setProjects([]);
      })}><LogOut size={17} /> Sign out</button></header>
      {error && <p role="alert">{error}</p>}
      <section>
        <small>{membership?.role} / {profile.email}</small>
        <h1>{membership?.organization.name ?? 'No workspace assigned'}</h1>
        {github?.required && <div className="row between">
          {github.login ? <><span>GitHub ? @{github.login}</span>
            <button disabled={busy} onClick={() => {
              if (confirm('Disconnect GitHub? New deployments will require a linked account. Running apps will not stop.')) {
                void perform(async () => { await api('github', undefined, 'DELETE'); await refresh(); });
              }
            }}>Disconnect GitHub</button></> : github.configured ?
            <button className="solid" disabled={busy} onClick={() => perform(async () => {
              location.assign((await api('github/start', {})).url);
            })}>Connect GitHub</button> : <p>GitHub linking requires the operator to configure GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.</p>}
        </div>}
        {membership && <Projects projects={projects} role={membership.role} busy={busy}
          key={github?.login ?? 'unlinked'} linkedMode={!!github?.required} login={github?.login}
          base={`workspaces/${membership.organization.id}/projects`} perform={perform}
          update={setProjects} />}
      </section>
    </main>;
  }

  return <main className="entry">
    <aside><Brand /><Stack /><div className="caption">
      <h2>Your apps.<br />Your infrastructure.</h2>
      <p>A self-hosted workspace for your applications and environments.</p>
    </div></aside>
    <section className="access">
      <form onSubmit={submit}>
        <div className="tag"><Server size={16} /> Developer console</div>
        <h1>{register ? 'Create your account' : 'Welcome back'}</h1>
        <p>{register ? 'Set up your personal workspace.' : 'Sign in to your DeployDeck workspace.'}</p>
        <label htmlFor="email">Email address</label>
        <div className="field"><Mail /><input id="email" name="email" type="email" placeholder="you@example.com" required autoComplete="email" maxLength={254} /></div>
        <label htmlFor="password">Password</label>
        <div className="field"><LockKeyhole /><input key={String(register)} id="password" name="password" type={visible ? 'text' : 'password'} placeholder={register ? 'At least 12 characters' : 'Enter your password'} minLength={12} maxLength={128} required autoComplete={register ? 'new-password' : 'current-password'} />
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Please wait...' : register ? 'Create account' : 'Sign in'}<ArrowRight size={19} /></button>
        <footer>{register ? 'Already have an account?' : 'New to DeployDeck?'} <button disabled={busy} type="button" onClick={() => {
          setRegister(!register); setVisible(false); setError('');
        }}>{register ? 'Sign in' : 'Create account'}</button></footer>
      </form>
    </section>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
