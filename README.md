# DeployDeck

Self-hosted application management, currently at **Phase 7: multi-runtime releases**. Create projects, connect public GitHub branches, configure environments and run approved applications locally. See the [operations guide](OPERATIONS.md) for supervised services, TLS, monitoring, backups and limitations. This is not a public multi-tenant sandbox.

## Local development

Use Node.js 24, npm 11 and Docker with Compose. Run in this directory, not the parent repository:

```powershell
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set `VARIABLE_KEY` in `.env` to the generated 64 hexadecimal characters **once**. Back up this key securely, separately from the database. Replacing it makes existing values unreadable. For an existing Phase 1 installation, add only the new setting; do not overwrite `.env`. Restart the API after editing the environment. Missing or malformed keys disable variable writes.

```powershell
npm ci
docker compose up -d --wait
npx prisma generate
npm run db:deploy
npm run dev
```

On macOS/Linux use `cp .env.example .env` instead. Open **http://localhost:5186** and choose **Create account**. Use at least 12 characters for the password. Vite proxies `/api` to Nest on `127.0.0.1:3100`. The exact browser origin must match `WEB_ORIGIN` for writes. The database listens on loopback port 55432. Stop the dev processes with Ctrl+C and run `docker compose down` to stop PostgreSQL while retaining the volume.

The example credentials are local only. Before initializing a new volume with a different password, update both variables in `.env` and URL-encode the password in `DATABASE_URL`. Never commit `.env`. This development setup is not intended for public exposure.

## Per-user GitHub accounts

For a trusted group, set `GITHUB_ACCOUNT_REQUIRED=true` in the API environment. The default `false` keeps the original manual public repository form. Do not switch back to manual mode to resolve a login problem: doing so disables ownership checks and restores shared webhook handling.

1. Register a dedicated GitHub OAuth App. For local development use homepage `http://localhost:5186` and callback `http://localhost:5186/github/callback`. For production use the exact HTTPS `WEB_ORIGIN` plus `/github/callback`. This is a dashboard route, not an API route. Serve the SPA fallback and avoid logging callback query strings.
2. Put the app's `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in the API environment only, never in frontend variables or repository settings. Run `npx prisma generate` with the API and worker stopped, then `npm run db:deploy`, rebuild and restart. Missing credentials prevent new connections, not a fallback to manual entry.
3. Sign in to DeployDeck, click **Connect GitHub**, authorize, then open a project and browse your public repositories. Select a repository, load branches and save. Each DeployDeck user links their own GitHub account; disconnect before changing accounts. Disconnecting does not stop queued or running releases or revoke GitHub's OAuth grant. Revoke the grant on GitHub separately if needed.
4. Review and approve each commit and runtime as described below. Linking is not execution approval. Shared push hooks are disabled in this mode, including previously configured hooks. Use manual deployments. Existing workspace roles still govern project access.

The API binds a single-use ten-minute OAuth state and PKCE verifier to the current session in memory. Restarting the API cancels pending connections. It discards the token after reading the authenticated profile, storing only the unique numeric GitHub ID and display login. Public metadata requests use anonymous GitHub limits. Branch discovery, saving, detection, deployment and rollback check the current public repository owner ID, not a typed username. Only personal public repositories are supported, not private, organization or collaborator-only access. This does not sandbox untrusted tenants; keep the console behind a trusted gateway.

## Run the deployment worker

Before upgrading, stop Phase 3 deployments in the console and wait for cleanup. Stop the old processes, keep the existing `.env`, and run the setup commands from `npm ci` through `npm run dev`. Compose starts PostgreSQL, Redis (loopback 56379) and Nginx (loopback 5187). Run `docker compose down` only after stopping deployments and the worker.

1. Connect a public repository, select an environment and use **Detect runtime** or choose manually. Static packages only root `index.html`; Node packages only root `server.js`, with built-in modules only. These entry files must be UTF-8 and at most 2 MiB. Node must listen on `0.0.0.0:8080`. For multi-file projects see below.
2. Review the exact commit and runtime. Set `APPROVED_SOURCES` in `.env` to a comma-separated list of `owner/repo@<full-40-character-commit-sha>:<runtime>` with `static`, `node`, `vite`, `fastapi` or `fullstack`. Do not include angle brackets. Empty means deny all. Approval is global to the worker, not scoped to a user. Review each new revision before adding it.
3. In a separate terminal on the same machine, run `npm run worker` with Git and Docker available. Run only one worker. Restart it after changing approvals. The API never needs Docker access.
4. Click **Deploy**. The API resolves the branch head and saves a queued record. The worker submits IDs to BullMQ, verifies approval, checks the clone matches the pinned SHA, and builds from a fixed template. A moved branch requires a new request. When no worker is running, requests remain queued. An unapproved attempt fails and shows the source identifier in history.
5. Open `http://<deployment-id>.localhost:5187` from the console. Each release gets a new URL. The worker checks `GET /` through Nginx (2xx/3xx, two-second timeout, ten startup attempts). A replacement retires the old container only after passing readiness. The worker checks running apps on each reconciliation cycle and removes them after three consecutive failed HTTP checks or process exit. A refused proxy connection leaves health stale instead. Stop workloads before deleting an environment. Stopping the worker alone does not stop containers.

Node and Python services snapshot encrypted environment values at submission. Only single-line values are supported. `PORT`, `PATH`, `NODE_OPTIONS`, `NODE_PATH` and names starting with `LD_` are reserved. Static and Vite frontends do not receive secrets. The worker passes values at runtime, not during the build. Docker administrators and the application can read them. Exact-value masking in captured logs cannot protect transformed values; never log secrets. Releases that passed readiness retain encrypted snapshots until their environment is deleted. Rollback restores old values even if subsequently edited or deleted; revoke compromised credentials at their issuer.

### Multi-file runtimes

Apply migrations and restart the API and single worker before using these options. `GET .../deployments/detect` suggests a runtime from the public Git tree without executing code. Detection is a heuristic, not approval. The worker checks the pinned revision independently. All five runtime names work for manual releases, signed pushes and rollback.

- `vite`: looks under `frontend`, `web`, `client`, then the repository root for `package.json` and `index.html`. Requires `package-lock.json`. Node 24 runs `npm ci --ignore-scripts` then Vite with networking disabled for compilation. Nginx serves `dist` with SPA fallback. Default probe: `/`.
- `fastapi`: looks for `requirements.txt` at root, `backend` or `api`. Include FastAPI and Uvicorn and use Python 3.13 compatible wheels. Module candidates are `backend.app`, `backend.main`, `main`, `app`, with an ASGI object named `app`. Default probe: `/openapi.json`. The working copy lives on 64 MiB temporary storage. Changes disappear on removal.
- `fullstack`: builds both images, runs two separately capped containers sharing a network namespace and routes `/api/` to Uvicorn on loopback port 8000 without stripping the prefix. Both `/` and `/api/health` must answer. Use relative `/api` calls. For development bundles the web proxy also replaces literal `http://127.0.0.1:8000/api` and `http://localhost:8000/api` in served JS; avoid integrity hashes on rewritten assets. Logs and measurements combine both services; either exit fails the release.

Override defaults in the app repository's root `deploydeck.json`, for example:

```json
{"webRoot":"frontend","apiRoot":".","output":"dist","module":"backend.app","healthPath":"/api/health"}
```

Roots are repository-relative, output is web-root-relative, and the module is relative to the Python root. Combined health paths must start with `/api/`. No arbitrary commands, symlinks or submodules. Source archives are capped at 32 MiB. Review all files, Vite plugins and dependencies before approval: compilation executes repository code inside the builder, dependency installs require network, and runtime caps do not cap the Docker builder. Keep credentials out of source. Use `npm run smoke:services` with Compose running, Docker BuildKit, npm, tar and network access to exercise a disposable two-service fixture; this is separate from CI.

**Trust boundary:** use a dedicated development Docker host with trusted sources and users only. The worker has privileged access to the daemon. Applications run as non-root with read-only filesystems, dropped capabilities, 0.5 CPU, 256 MiB memory and 64 PIDs. Apps publish no host ports. They share a network with Nginx and each other, separate from PostgreSQL and Redis. Outbound networking is not isolated, and these controls are not a sandbox for hostile code. Build cache may remain on the host. No public app routing or TLS.

### Bring your own API and hosting

After upgrading, stop the API and worker before `npx prisma generate` on Windows, run `npm run db:deploy`, rebuild and restart both. Open **Environments > Hosting & backend**. These settings are public workspace metadata. Never put tokens or provider credentials here. `PUT .../environments/:environmentId/hosting` saves `provider`, `destination`, `backendUrl` and `customDomain` together. Empty strings clear optional values.

For a hosted backend, save an HTTPS base such as `https://api.example.com/api`, select **React / Vite**, and use `import.meta.env.VITE_API_URL` in the frontend. Allow the deployed browser origin in the API's CORS policy. The URL is pinned when queuing a Vite release, including pushes, and reused on rollback. Fullstack instead uses its paired local API. The management API never requests the supplied URL. DeployDeck cannot infer arbitrary endpoints or change backend authentication.

**Local Docker and cloud publishing are separate.** The Deploy button and GitHub push always run the local worker. Choose a provider, save the settings and download the helper and plan into a trusted directory. Use Node 24. For S3, Firebase Hosting or Railway, put a reviewed, already-built static site in `dist/` beside the downloads. Do not supply a source checkout or secrets. Build with `VITE_API_URL` set if needed. The helper stages a copy and substitutes the same two development API literals as the local proxy. It does not rebuild source or support integrity hashes for rewritten files.

1. Run `node deploydeck-agent.mjs` offline. It checks the plan and build and previews a fixed command. This is a rules-based CLI, not a model or a background daemon.
2. Verify the destination, CLI identity, permissions and costs. Sign in to the relevant provider CLI locally. Run `node deploydeck-agent.mjs --publish` and type the exact target to confirm. Publishing needs a network connection and can overwrite live content. Never publish a plan you did not review.
3. Use an existing S3 bucket (AWS CLI sync without delete), Firebase project (Firebase CLI, default Hosting site only), linked Railway project/environment and website service (Railway CLI), or existing Git-linked Render service (Render CLI triggers its configured branch, **not** local files). For Render configure the build root, output and public Vite variable on the service. Firestore is separate: configure its SDK and database rules in your app; this helper never deploys data or rules.
4. Add your registered domain in the hosting provider console. Follow its ownership verification, DNS and TLS steps; for S3 use CloudFront with a certificate. Saving a hostname is not ownership verification. Check HTTPS and a real API request before switching traffic. Provider deployment logs and rollback remain with the provider.

### GitHub push deployments

Set a long, random `GITHUB_WEBHOOK_SECRET` in `.env` and restart the API. This is a single operator-controlled secret for the installation; do not share it with tenants. Forward **only** `POST /api/hooks/github` through a trusted HTTPS endpoint to Nest. GitHub cannot reach localhost directly. Configure a repository webhook for push events with JSON and the same secret. Select a push runtime per environment. Saving or disconnecting the repository resets this setting.

The API verifies `X-Hub-Signature-256` against the raw payload, matches the connected repository and branch, and deduplicates identical deliveries per environment. The default JSON body limit is 100 KiB. Redeliver busy (409) or throttled (429) requests after waiting. Each SHA still requires worker approval. If an unapproved push failed, review it, update approvals, restart the worker and deploy manually.

## Dashboard and monitoring

The workspace refreshes every ten seconds. It counts healthy apps and pending releases and lists the ten newest deployment attempts. Select a row to open its environment. Failed attempts in this list trigger dismissible in-app alerts while the console is open. Dismissals last until the dashboard unmounts; no email or external notifications are sent.

Open an environment to inspect deployment history and manage encrypted variables. Expand a release, switch between build and runtime output, filter lines or pause the view without stopping the app. Logs are bounded snapshots, not an archival stream. The worker captures Docker build progress and refreshes runtime logs during reconciliation. The API checks for changes every two seconds over server-sent events, revalidating the session and project access. Disable response buffering for event streams behind an additional proxy. On connection errors the console falls back to polling; use Refresh deployments to reconnect.

The worker samples running containers with a batched Docker stats call independently of health checks. CPU is a percentage of one core (50% corresponds to the 0.5-core limit). Memory is shown in MiB against the 256 MiB limit. Only the latest sample is stored; the dashboard marks samples older than 30 seconds unavailable rather than reporting zero. The API never contacts Docker.

### Deployment API

Relative to `/api/workspaces/:workspaceId/projects/:projectId/environments/:environmentId/deployments`:

- `POST /` with `{ "runtime": "static" }` or `{ "runtime": "node" }` returns 202 and a pinned deployment. One candidate may build alongside the live release (409 if already pending).
- `GET /` returns the latest 15 records plus older running releases with bounded logs, readiness, last check time and failure count. Viewers have read access. Runtime capture uses the last 80 lines and retains up to 8192 characters per log.
- `GET /stream` sends ordered `ids` and `changed` records, including nullable `cpuPercent`, `memoryMiB` and `sampledAt`. The initial event includes all visible records; heartbeats can have an empty `changed` list.
- `PUT /push` with a supported runtime or `off` configures automatic deployment.
- `POST /:id/rollback` rebuilds a previously healthy stopped or failed release from its original SHA and encrypted snapshot. The commit must still be available from GitHub and approved. Base image tags may change; this is not byte-identical image restoration.
- `POST /:id/stop` with `{}` returns 202 for cancellation or a stop request. Developers and owners can start and stop workloads.

## Verification

- `npm run lint` runs ESLint over the TypeScript applications, tests and startup scripts.
- Stop the dev servers and worker first. Run `npx playwright install chromium --only-shell` once, then `npm run test:e2e`. Use an isolated migrated development database, local example origin, and a valid `VARIABLE_KEY`. Playwright starts its own servers, exercises the browser against the real API and injects a failed deployment fixture without running repository code. It removes its temporary workspace and account.
- [GitHub Actions](.github/workflows/verify.yml) runs lint, builds, database tests and Chromium on pushes and pull requests using disposable PostgreSQL. It does not deploy, connect to GitHub repositories or require deployment secrets.
- `npm run build` compiles the Nest API and type-checks and bundles React.
- Stop the worker before `npm test` so it cannot consume queued test fixtures. Jest and Supertest use the migrated **development** database. Tests create random accounts and remove their fixtures. Never point them at production.
- `npx prisma migrate status` checks the database against checked-in migrations.
- `GET /api/health` checks PostgreSQL connectivity; it does not report the health of deployed apps.

## Boundaries

- [API](apps/api/src): registration creates the user, owner membership, workspace, audit event and session in a transaction. Passwords use salted scrypt. Only a digest of the seven-day session token is stored. The HTTP-only cookie is restricted to `/api` and requires HTTPS in production mode. Logout revokes it server-side.
- [Web](apps/web/src): same-origin login and project management for the first membership. There is no team management yet.
- [Schema](prisma/schema.prisma): PostgreSQL is the source of truth for queued work, build results and deployment state. Partial unique indexes enforce one candidate and one non-retiring live release per environment.
- [Worker](apps/api/src/worker.ts): reconciles pending and running work independently of Nest. The [runner](apps/api/src/runner.ts) owns Git and Docker operations. The management API must never execute repositories or mount the Docker socket.

## Project API

Use the session cookie from registration or login. Send the configured `Origin` and JSON for writes. `GET /api/auth/me` lists workspace IDs. All paths below are relative to `/api/workspaces/:workspaceId/projects`.

| Method | Path | Request / result |
| --- | --- | --- |
| GET | `/` | Projects, connected repositories, environments and variable names only |
| GET | `/overview` | Active and ten most recent deployments with project and environment labels, without logs or variables |
| POST | `/` | `{ "name": "web-app" }`; creates development, staging and production |
| PATCH / DELETE | `/:projectId` | Rename with `{ "name": "new-name" }` or delete with children |
| POST | `/:projectId/branches` | `{ "owner": "octocat", "name": "Hello-World", "page": 1 }`; returns `branches` and `more` |
| PUT / DELETE | `/:projectId/repository` | Same payload plus `branch` to connect or replace; DELETE disconnects |
| POST | `/:projectId/environments` | `{ "name": "preview" }` |
| DELETE | `/:projectId/environments/:environmentId` | Remove environment and its variables |
| PUT | `/:projectId/environments/:environmentId/variables` | `{ "key": "LOG_LEVEL", "value": "info" }`; replaces any existing value |
| DELETE | `/:projectId/environments/:environmentId/variables/:key` | Remove one variable |

Viewers can read the project list. Developers can create and update; only owners can delete or disconnect. Project and environment names are unique within their parent, 1-63 characters, starting with an alphanumeric character. Variable names use letters, digits and underscores, cannot begin with a digit and are limited to 128 characters. Values accept 1-16384 characters without NUL. AES-256-GCM binds each value to the environment ID and key. Values are never returned by the API.

The console accepts `owner/name` or a GitHub HTTPS repository URL. The API uses unauthenticated public GitHub requests, 100 branches per page, and rechecks the selected branch on save. Private repositories and OAuth are not supported. GitHub may rate-limit requests from the same server. Responses include 400 for invalid input or an unknown public branch/repository, 401 for missing sessions, 403 for denied writes, 404 for inaccessible resources, 409 for duplicate names, 429 for local throttling and 502/503 for upstream or configuration errors.
