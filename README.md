# DeployDeck

Self-hosted application management, currently at **Phase 3: deployment engine**. Create projects, connect public GitHub branches, configure environments and run approved single-file applications locally.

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

## Run the deployment worker

For upgrades, stop the old processes, keep the existing `.env`, and run the setup commands from `npm ci` through `npm run dev`. Compose starts PostgreSQL and Redis (loopback 56379). Stop both with `docker compose down` only after stopping your deployments and worker.

1. Connect a public repository, select an environment and pick a runtime. Static packages only root `index.html`; Node packages only root `server.js`, with built-in modules only. The entry file must be UTF-8 and at most 2 MiB. Node must listen on `0.0.0.0:8080`. No package installation, repository Dockerfiles, other files or build scripts are supported.
2. Review the exact commit and runtime. Set `APPROVED_SOURCES` in `.env` to a comma-separated list of `owner/repo@<full-40-character-commit-sha>:static` or `owner/repo@<full-40-character-commit-sha>:node`. Do not include angle brackets. Empty means deny all. Approval is global to the worker, not scoped to a user. Review each new revision before adding it.
3. In a separate terminal on the same machine, run `npm run worker` with Git and Docker available. Run only one worker. Restart it after changing approvals. The API never needs Docker access.
4. Click **Deploy**. The API resolves the branch head and saves a queued record. The worker submits IDs to BullMQ, verifies approval, checks the clone matches the pinned SHA, and builds from a fixed template. A moved branch requires a new request. When no worker is running, requests remain queued. An unapproved attempt fails and shows the source identifier in history.
5. Open the loopback link when running. The console polls every five seconds while active. **Running** means Docker reports a running process, not HTTP readiness. Cancel queued work or stop a running container before redeploying or deleting its environment. Stopping the worker alone does not stop containers.

Node deployments snapshot encrypted environment values at submission. Only single-line values are supported. `PORT`, `PATH`, `NODE_OPTIONS`, `NODE_PATH` and names starting with `LD_` are reserved. Static deployments do not receive variables. The worker passes values at runtime, not during the build. Docker administrators and the application can read them. Exact-value masking in captured logs cannot protect transformed values; never log secrets. Snapshots are removed on stop or failure.

**Trust boundary:** use a dedicated development Docker host with trusted sources and users only. The worker has privileged access to the daemon. Applications run as non-root with read-only filesystems, dropped capabilities, 0.5 CPU, 256 MiB memory and 64 PIDs. Only a random loopback port is published. Outbound networking is not isolated, and these controls are not a sandbox for hostile code. Build cache may remain on the host. No public routing, rollback or health probes yet.

### Deployment API

Relative to `/api/workspaces/:workspaceId/projects/:projectId/environments/:environmentId/deployments`:

- `POST /` with `{ "runtime": "static" }` or `{ "runtime": "node" }` returns 202 and a pinned deployment. Only one active deployment per environment is allowed (409 otherwise).
- `GET /` returns the latest 15 records with bounded build and runtime logs, status and local port. Viewers have read access. Runtime capture uses the last 80 lines and retains up to 8192 characters per log.
- `POST /:id/stop` with `{}` returns 202 for cancellation or a stop request. Developers and owners can start and stop workloads.

## Verification

- `npm run build` compiles the Nest API and type-checks and bundles React.
- Stop the worker before `npm test` so it cannot consume queued test fixtures. Jest and Supertest use the migrated **development** database. Tests create random accounts and remove their fixtures. Never point them at production.
- `npx prisma migrate status` checks the database against checked-in migrations.
- `GET /api/health` checks PostgreSQL connectivity; it does not report the health of deployed apps.

## Boundaries

- [API](apps/api/src): registration creates the user, owner membership, workspace, audit event and session in a transaction. Passwords use salted scrypt. Only a digest of the seven-day session token is stored. The HTTP-only cookie is restricted to `/api` and requires HTTPS in production mode. Logout revokes it server-side.
- [Web](apps/web/src): same-origin login and project management for the first membership. There is no team management yet.
- [Schema](prisma/schema.prisma): PostgreSQL is the source of truth for queued work, build results and deployment state. A partial unique index in the deployment migration enforces one active release per environment.
- [Worker](apps/api/src/worker.ts): reconciles pending and running work independently of Nest. The [runner](apps/api/src/runner.ts) owns Git and Docker operations. The management API must never execute repositories or mount the Docker socket.

## Project API

Use the session cookie from registration or login. Send the configured `Origin` and JSON for writes. `GET /api/auth/me` lists workspace IDs. All paths below are relative to `/api/workspaces/:workspaceId/projects`.

| Method | Path | Request / result |
| --- | --- | --- |
| GET | `/` | Projects, connected repositories, environments and variable names only |
| POST | `/` | `{ "name": "web-app" }`; creates development, staging and production |
| PATCH / DELETE | `/:projectId` | Rename with `{ "name": "new-name" }` or delete with children |
| POST | `/:projectId/branches` | `{ "owner": "octocat", "name": "Hello-World", "page": 1 }`; returns `branches` and `more` |
| PUT / DELETE | `/:projectId/repository` | Same payload plus `branch` to connect or replace; DELETE disconnects |
| POST | `/:projectId/environments` | `{ "name": "preview" }` |
| DELETE | `/:projectId/environments/:environmentId` | Remove environment and its variables |
| PUT | `/:projectId/environments/:environmentId/variables` | `{ "key": "LOG_LEVEL", "value": "info" }`; replaces any existing value |
| DELETE | `/:projectId/environments/:environmentId/variables/:key` | Remove one variable |

Viewers can read the project list. Developers can create and update; only owners can delete or disconnect. Project and environment names are unique within their parent, 1-63 characters, starting with an alphanumeric character. Variable names use letters, digits and underscores, cannot begin with a digit and are limited to 128 characters. Values accept 1-16384 characters without NUL. AES-256-GCM binds each value to the environment ID and key. Values are never returned by the API.

The console accepts `owner/name` or a GitHub HTTPS repository URL. The API uses unauthenticated public GitHub requests, 100 branches per page, and rechecks the selected branch on save. Private repositories, OAuth, cloning and webhooks are not supported. GitHub may rate-limit requests from the same server. Responses include 400 for invalid input or an unknown public branch/repository, 401 for missing sessions, 403 for denied writes, 404 for inaccessible resources, 409 for duplicate names, 429 for local throttling and 502/503 for upstream or configuration errors.
