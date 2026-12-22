import { detect } from './runtimes';
import { validBackend } from './hosting';

export class RunnerError extends Error {}

export function servicePlan(runtime: string, files: Set<string>, manifest = '{}', backendUrl?: string | null) {
  if (backendUrl && (runtime !== 'vite' || !validBackend(backendUrl))) throw new RunnerError('Invalid external backend URL.');
  let options;
  try { options = JSON.parse(manifest); } catch { throw new RunnerError('Invalid deploydeck.json syntax.'); }
  const keys = ['webRoot', 'apiRoot', 'output', 'module', 'healthPath'];
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key =>
    !keys.includes(key) || typeof options[key] !== 'string' || options[key].length > 128)) {
    throw new RunnerError(`Invalid deploydeck.json. Supported string settings: ${keys.join(', ')}.`);
  }
  const defaults = detect(files);
  const webRoot: string = options.webRoot ?? defaults.webRoot;
  const apiRoot: string = options.apiRoot ?? defaults.apiRoot;
  const output: string = options.output ?? 'dist';
  const combined = runtime === 'fullstack';
  const healthPath: string = options.healthPath ?? (combined ? '/api/health' : runtime === 'fastapi' ? '/openapi.json' : '/');
  const relative = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
  if (![webRoot, apiRoot].every(root => root === '.' || relative.test(root)) || !relative.test(output) ||
      !/^\/[A-Za-z0-9_./-]*$/.test(healthPath) || healthPath.includes('..') || healthPath.includes('//') ||
      (combined && !healthPath.startsWith('/api/'))) throw new RunnerError('Invalid build directory or health path in deploydeck.json.');
  const web = webRoot === '.' ? '' : `${webRoot}/`;
  const api = apiRoot === '.' ? '' : `${apiRoot}/`;
  const module: string = options.module ?? ['backend.app', 'backend.main', 'main', 'app'].find(candidate =>
    files.has(`${api}${candidate.replaceAll('.', '/')}.py`)) ?? 'main';
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(module)) throw new RunnerError('Invalid Python module in deploydeck.json.');
  const requireFile = (path: string) => {
    if (!files.has(path)) throw new RunnerError(`Missing ${path}. Check the runtime and deploydeck.json settings.`);
  };
  if (runtime !== 'fastapi') for (const file of ['package.json', 'package-lock.json', 'index.html']) requireFile(web + file);
  if (runtime !== 'vite') {
    requireFile(`${api}requirements.txt`);
    requireFile(`${api}${module.replaceAll('.', '/')}.py`);
  }
  return { webRoot, apiRoot, output, module, combined, healthPath, backendUrl };
}

export function pythonTemplate(plan: ReturnType<typeof servicePlan>) {
  const address = plan.combined ? '127.0.0.1' : '0.0.0.0';
  const port = plan.combined ? '8000' : '8080';
  const command = `cp -R /source/. /tmp/app && cd /tmp/app/${plan.apiRoot} && exec python -m uvicorn ${plan.module}:app --host ${address} --port ${port}`;
  return `FROM python:3.13-slim
ADD source.tar /source/
WORKDIR /source/${plan.apiRoot}
RUN python -I -m pip install --no-cache-dir --only-binary=:all: -r requirements.txt
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
USER 65532:65532
CMD ${JSON.stringify(['sh', '-ec', command])}
`;
}

export function webTemplate(plan: ReturnType<typeof servicePlan>) {
  return `FROM node:24-alpine AS build
WORKDIR /source
RUN chown node:node /source
ADD --chown=node:node source.tar /source/
WORKDIR /source/${plan.webRoot}
USER node
RUN npm ci --ignore-scripts --no-audit --no-fund
${plan.backendUrl || plan.combined ? `ENV VITE_API_URL=${plan.backendUrl || '/api'}` : ''}
RUN --network=none node node_modules/vite/bin/vite.js build --outDir ${plan.output} && test -f ${plan.output}/index.html
FROM nginx:alpine
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /source/${plan.webRoot}/${plan.output}/ /site/
USER 65532:65532
ENTRYPOINT ["nginx", "-g", "daemon off;"]
`;
}

export function webProxy(combined: boolean, backendUrl?: string | null) {
  const base = backendUrl || '/api';
  return `pid /tmp/nginx.pid;
error_log /dev/stderr;
events { worker_connections 256; }
http {
  include /etc/nginx/mime.types;
  access_log /dev/stdout;
  client_body_temp_path /tmp/client;
  proxy_temp_path /tmp/proxy;
  fastcgi_temp_path /tmp/fastcgi;
  uwsgi_temp_path /tmp/uwsgi;
  scgi_temp_path /tmp/scgi;
  server {
    listen 8080;
    root /site;
    ${combined ? 'location ^~ /api/ { proxy_pass http://127.0.0.1:8000; }' : ''}
    ${combined || backendUrl ? `
    location ~ \\.m?js$ {
      sub_filter_types application/javascript text/javascript;
      sub_filter_once off;
      sub_filter 'http://127.0.0.1:8000/api' '${base}';
      sub_filter 'http://localhost:8000/api' '${base}';
    }` : ''}
    location / { try_files $uri $uri/ /index.html; }
  }
}
`;
}
