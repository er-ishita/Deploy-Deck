export const runtimes = ['static', 'node', 'vite', 'fastapi', 'fullstack'] as const;
export type Runtime = typeof runtimes[number];

export function detect(files: Set<string>) {
  const web = ['frontend/', 'web/', 'client/', ''].find(prefix =>
    files.has(`${prefix}index.html`) && files.has(`${prefix}package.json`));
  const python = ['','backend/', 'api/'].find(prefix => files.has(`${prefix}requirements.txt`));
  const runtime = web !== undefined ? (python !== undefined ? 'fullstack' : 'vite') :
    python !== undefined ? 'fastapi' : files.has('server.js') ? 'node' : files.has('index.html') ? 'static' : null;
  return { runtime, webRoot: web?.slice(0, -1) || '.', apiRoot: python?.slice(0, -1) || '.', manifest: files.has('deploydeck.json') };
}
