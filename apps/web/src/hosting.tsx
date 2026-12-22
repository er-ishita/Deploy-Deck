import { useState } from 'react';

const targets = {
  local: ['DeployDeck / local Docker', '', 'Use Deploy below. Public DNS and TLS require your own reverse proxy.'],
  s3: ['Amazon S3', 'Existing bucket name', 'Upload a static build. Use CloudFront with a certificate and a DNS alias for HTTPS.'],
  firebase: ['Firebase Hosting', 'Firebase project ID', 'Publishes the default Hosting site. Add your domain in Hosting and verify DNS. Firestore is a database, not an app host.'],
  railway: ['Railway', 'Website service ID', 'Link the intended project and environment with the Railway CLI. Add a custom domain in Networking.'],
  render: ['Render', 'Render service ID', 'Deploys the linked Git source, not local files. Set VITE_API_URL in Render before deploying. Use Settings / Custom Domains.'],
};

export type Settings = { provider: keyof typeof targets; destination: string | null; backendUrl: string | null; customDomain: string | null };

export function Hosting({ settings, save }: { settings: Settings; save: (value: Settings) => void }) {
  const [provider, choose] = useState(settings.provider ?? 'local');
  const [destination, target] = useState(settings.destination ?? '');
  const [backendUrl, backend] = useState(settings.backendUrl ?? '');
  const [customDomain, domain] = useState(settings.customDomain ?? '');
  const values = { provider, destination: destination.trim(), backendUrl: backendUrl.trim().replace(/\/$/, ''), customDomain: customDomain.trim().toLowerCase() };
  const dirty = Object.entries(values).some(([key, value]) => value !== (settings[key as keyof Settings] ?? ''));
  const cloud = provider !== 'local';
  return <details className="hosting">
    <summary>Hosting &amp; backend / {targets[provider][0]}</summary>
    <form onSubmit={event => { event.preventDefault(); save(values); }}>
      <label htmlFor="backend-url">Public backend URL (optional)</label>
      <input id="backend-url" type="url" maxLength={512} placeholder="https://api.example.com/api" value={backendUrl} onChange={event => backend(event.target.value)} />
      <p>Choose React / Vite for an existing API. Use import.meta.env.VITE_API_URL in your app and allow the frontend origin in your API's CORS settings. Never include secrets.</p>
      <label htmlFor="provider">Frontend hosting</label>
      <select id="provider" value={provider} onChange={event => { choose(event.target.value as Settings['provider']); target(''); }}>
        {Object.entries(targets).map(([key, option]) => <option key={key} value={key}>{option[0]}</option>)}
      </select>
      {cloud && <><label htmlFor="destination">{targets[provider][1]}</label>
        <input required id="destination" maxLength={128} value={destination} onChange={event => target(event.target.value)} /></>}
      <label htmlFor="custom-domain">Registered domain (optional)</label>
      <input id="custom-domain" placeholder="app.example.com" maxLength={253} value={customDomain} onChange={event => domain(event.target.value)} />
      <p>{targets[provider][2]} Saving does not change DNS or publish anything.</p>
      <button className="solid" disabled={!dirty}>{dirty ? 'Save hosting settings' : 'Settings saved'}</button>
    </form>
    {cloud && !dirty && <>
      <h4>Publish from your computer</h4>
      <p>Save both files in a trusted folder. {provider !== 'render' && 'Place your reviewed frontend build there as dist/. '}Run the offline check with Node 24.</p>
      <div className="row"><a download href="/deploydeck-agent.mjs">Download local helper</a>
        <a download="deploydeck-plan.json" href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(values, null, 2))}`}>Download plan</a></div>
      <code>node deploydeck-agent.mjs</code>
      <p>Sign in with the provider CLI, then add <code>--publish</code> and confirm the target. Cloud deployment may incur charges. The regular Deploy button only runs local Docker.</p>
    </>}
  </details>;
}
