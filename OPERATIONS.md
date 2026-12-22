# DeployDeck operations

## Scope and prerequisites

Run a single API and worker on a dedicated machine for trusted users and reviewed applications. Use Node 24, npm 11, Git, Docker Compose and a TLS reverse proxy. The Compose Nginx service routes applications on loopback; it does not terminate TLS for the console. Registration is open to anyone who can reach the console. Restrict access to trusted operators via a private network or an authenticated gateway. Do not expose the development servers, database, Redis, monitoring ports or Docker API to the internet.

Use separate operating-system identities. Only the worker needs Docker access. Give both services read access to their configuration; keep the worker's approval list under operator control. Restrict write access to the checkout, build output and proxy configuration. If monitoring is enabled, both identities need write access to `.metrics` only. Apps share a Docker network and have outbound connectivity; resource caps do not isolate hostile workloads. The application links require a browser on the Docker host or separately configured private routing.

## Install and run

1. Follow [local setup](README.md#local-development) through environment configuration. Use fresh database credentials, a permanent 32-byte hex `VARIABLE_KEY`, and an exact HTTPS `WEB_ORIGIN` without a trailing slash. Do not reuse the example password. Store secrets outside version control. Leave `APPROVED_SOURCES` empty until review. Use the webhook instructions in the README only if required.
2. Install and build before setting `NODE_ENV=production` so the build tools are installed. Start the base Compose services, then migrate. Never run development tests against this database.

```sh
npm ci
npx prisma generate
npm run lint
npm run build
docker compose up -d --wait
npm run db:deploy
npx prisma migrate status
```

3. Set `NODE_ENV=production` in the service supervisor for secure cookies. Start `npm run start:api` and `npm run start:worker` independently from the repository root. Configure restart-on-failure, log rotation and graceful termination. Allow active builds to finish before upgrades. Do not run multiple workers or start watch mode as a service.
4. Serve only `apps/web/dist` at the HTTPS origin. Forward `/api/` to `127.0.0.1:3100`, keeping the path intact. Example inside an existing TLS-enabled Nginx server block:

```nginx
root /srv/deploydeck/apps/web/dist;
location / { try_files $uri $uri/ /index.html; }
location /api/ {
    proxy_pass http://127.0.0.1:3100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 90s;
}
```

5. Set `TRUST_LOCAL_PROXY=true` **only** for a single trusted host-local proxy that overwrites forwarded headers as above and when no untrusted local process can contact Nest. Otherwise leave it false. Limits are per client IP and route per API process: eight login or registration requests per minute each, twenty for other routes. Restarting resets counters. Apply gateway limits for distributed workloads. Keep event streams unbuffered and allow the 12-second heartbeat.
6. Verify `GET /api/health` returns `{"status":"ok"}`. This tests PostgreSQL, not the deployment worker. Sign in, check activity and exercise a reviewed staging release through readiness, replacement and stop. Verify one worker is running and that approved identifiers match exactly. CI checks changes but never releases them automatically.

## Optional monitoring

Set `MONITORING_ENABLED=true` for both services. Create `.metrics` at the repository root with a shared writable group and readable metric files before starting monitoring. Use a unique, long `GRAFANA_ADMIN_PASSWORD` in the Compose environment. From the root:

```sh
docker compose --env-file .env -f monitoring/compose.yaml up -d
docker compose --env-file .env -f monitoring/compose.yaml ps
docker compose --env-file .env -f monitoring/compose.yaml exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
```

Restart the API and worker after enabling metrics. Each publishes an atomic textfile. The exporter reads this directory read-only and does not mount Docker or consume database credentials. Prometheus scrapes every 15 seconds, retaining 15 days of data. Visit `http://127.0.0.1:59090` and query `time() - deploydeck_heartbeat_seconds`. Expect both `api` and `worker` below 45 seconds during normal operation. Missing series mean the publisher has not written a sample or the exporter is unavailable. A healthy scrape alone does not prove the services are alive: files survive process exits.

Sign in to `http://127.0.0.1:53000` as `admin` and open **DeployDeck / Operations**. The password initializes the persistent Grafana database only on first boot; rotate through Grafana thereafter. The dashboard shows heartbeat ages, HTTP rates, deployment counts by state (including retained history), and aggregate CPU and memory from running applications sampled within the last 30 seconds. No fresh samples means no new resource data. There is no external paging configured. Stop monitoring with `docker compose --env-file .env -f monitoring/compose.yaml down` without deleting volumes.

## Logs, backup and recovery

- Capture JSON stdout and stderr from both services. Request events carry an `X-Request-Id`, route template, method, response status and elapsed milliseconds; worker events refer to deployment IDs. Access logs omit request bodies, query values and cookies. Restrict access to diagnostics and application output: runtime masking cannot guarantee removal of secrets.
- Back up PostgreSQL using a consistent PostgreSQL dump and securely back up the original `VARIABLE_KEY` separately. Retain the approved-source list, deployment revision, configuration and monitoring volumes according to retention needs. Test restoring to an isolated database with the worker stopped. Verify migrations and decryptability using a trusted staging workload before enabling jobs. Never assume deleting a live variable erases historical snapshots.
- Before upgrading, drain jobs, stop the worker and API, back up data and verify schema compatibility. Rebuild, apply checked-in migrations, restart and recheck health. For an application failure, use the console rollback with the original SHA still approved and available. For a management upgrade failure, restore a compatible build and schema together; do not blindly reverse migrations or purge volumes. Review queued records and existing app containers before restarting the worker.
- Review dependency advisories, image versions and trust boundaries before real deployments. These checks do not certify production security, high availability or disaster recovery.
