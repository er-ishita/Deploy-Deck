# DeployDeck

[![Verify DeployDeck](https://github.com/er-ishita/Deploy-Deck/actions/workflows/verify.yml/badge.svg)](https://github.com/er-ishita/Deploy-Deck/actions/workflows/verify.yml)
![Node.js 24](https://img.shields.io/badge/Node.js-24-339933)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED)

**DeployDeck is a self-hosted dashboard for deploying public GitHub projects to your own Docker host.** Choose a branch and environment, deploy a reviewed commit, inspect logs and health, and roll back to a previously healthy release.

[Quick start](#local-development) · [Deploy your first app](#deploy-your-first-app) · [Troubleshooting](#troubleshooting) · [Operations guide](OPERATIONS.md)

> [!IMPORTANT]
> Use DeployDeck with trusted users and reviewed code on a dedicated host. Registration is open to anyone who can reach the console. Keep it private. GitHub account linking verifies ownership; it does not make arbitrary builds safe.

## Table of contents

1. [Features](#features) · [Tech stack](#tech-stack) · [Architecture](#architecture)
2. [Prerequisites](#prerequisites) · [Local development](#local-development) · [Configuration](#configuration)
3. [Deploy your first app](#deploy-your-first-app) · [Supported runtimes](#supported-runtimes) · [Variables and rollback](#variables-and-rollback)
4. [GitHub accounts](#per-user-github-accounts) · [Push deployments](#github-push-deployments)
5. [External APIs and cloud publishing](#bring-your-own-api-and-hosting) · [Dashboard and monitoring](#dashboard-and-monitoring)
6. [Troubleshooting](#troubleshooting) · [Self-hosting](#self-hosting) · [Project structure](#project-structure)
7. [Testing and CI](#verification) · [API reference](#api-reference) · [Contributing](#contributing)

## Features

- **Projects and environments:** start with development, staging and production, or add a preview environment. Configure encrypted variables separately for each.
- **GitHub integration:** enter a public repository manually or require each user to link a GitHub account and select a personally owned repository.
- **Controlled deployments:** detect a runtime, pin the branch to a commit and build only operator-approved revisions. A failed replacement leaves the healthy release running.
- **Observability:** follow build and runtime logs, inspect CPU and memory samples, and see failure alerts in the dashboard.
- **Recovery:** stop a workload or rebuild a previously healthy revision with its saved configuration.

**Where does my app run?** The dashboard's **Deploy** button runs containers on your Docker host. The optional [publishing helper](#bring-your-own-api-and-hosting) runs on your computer and uses a provider CLI. Hosting DeployDeck itself is a [separate setup](#self-hosting).

## Tech stack

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Dashboard | React, TypeScript, Vite | Project settings, deployment controls, live logs |
| Management API | Node.js 24, NestJS | Sessions, workspace roles, GitHub integration, deployment requests |
| Persistence | PostgreSQL 16, Prisma | Projects, release history, encrypted snapshots, audit events |
| Background jobs | Redis 7, BullMQ | Queue and process deployment work |
| Runtime and routing | Docker, Docker Compose, Nginx | Build images, run containers, route local application traffic |
| Monitoring | Prometheus, Grafana (optional) | Collect and visualize service metrics |
| Quality and CI | ESLint, Jest, Supertest, Playwright, GitHub Actions | Lint, build, API tests and browser verification |

## Architecture

```mermaid
flowchart LR
  Browser --> Console[React dashboard]
  Console -->|/api| API[NestJS API]
  API --> GitHub[GitHub API]
  API --> DB[(PostgreSQL)]
  Worker[Deployment worker] <-->|Queued records and status| DB
  Worker <--> Queue[Redis / BullMQ]
  Worker -->|Fetch pinned source| GitHub
  Worker -->|Build and run| Docker[Docker Engine]
  Docker --> Apps[Application containers]
  Browser -->|Release URL| Proxy[Nginx]
  Proxy --> Apps
```

The API records deployment requests in PostgreSQL. A separate worker submits jobs to BullMQ, checks approval, verifies the Git revision, builds the image and probes the new application through Nginx. **Only the worker needs Docker access.** The console can run without a worker, but deployments will stay queued.

## Prerequisites

- Git, Node.js **24** and npm **11**.
- A running Docker Engine with Docker Compose v2 and Linux containers. On Windows, start Docker Desktop before running the setup commands.
- Internet access to install dependencies, pull images and fetch public GitHub repositories. You do not need separate local PostgreSQL or Redis installations.

| Local service | Address | Purpose |
| --- | --- | --- |
| Dashboard | [http://localhost:5186](http://localhost:5186) | Sign in and manage projects |
| API | [http://127.0.0.1:3100/api/health](http://127.0.0.1:3100/api/health) | Check the API and database connection |
| Application proxy | `http://<deployment-id>.localhost:5187` | Open a running release from the Docker host |
| PostgreSQL / Redis | `127.0.0.1:55432` / `127.0.0.1:56379` | Internal services; keep private |

## Local development

### 1. Clone the repository

```sh
git clone https://github.com/er-ishita/Deploy-Deck.git
cd Deploy-Deck
```

Run all commands from this directory, including commands in a second terminal.

### 2. Configure the environment

For a **new installation only**, copy [.env.example](.env.example) to `.env`. Use `cp .env.example .env` on macOS/Linux or the following in PowerShell:

```powershell
Copy-Item .env.example .env
```

Generate a key locally:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Paste the 64 hexadecimal characters into `VARIABLE_KEY` in `.env`. Back up this key separately from the database. **Do not regenerate it on restart**: replacing it makes existing encrypted values unreadable. Leave GitHub OAuth disabled for the manual quick start. Never commit `.env`.

### 3. Start the dashboard and API

```powershell
npm ci
docker compose up -d --wait
npx prisma generate
npm run db:deploy
npm run dev
```

Open [http://localhost:5186](http://localhost:5186), choose **Create account** and use a password of at least 12 characters. Registration creates a personal workspace. Vite waits for the API and PostgreSQL to become healthy before it starts. Keep this terminal open.

### 4. Restart or shut down

For subsequent sessions, start Docker, run `docker compose up -d --wait`, then `npm run dev`. Start `npm run worker` in a separate terminal when deploying. To shut down, stop workloads in the console, wait for cleanup, stop both terminals with Ctrl+C and run `docker compose down`. This keeps the named database and Redis volumes. Stopping the worker alone does not stop workloads.

## Configuration

| Variable | How to use it |
| --- | --- |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | Keep credentials consistent. Change the local example password **before** creating a new volume for a non-development installation. URL-encode the password in the connection string. |
| `WEB_ORIGIN` | Exact dashboard origin, including scheme and port, without a trailing slash. Default: `http://localhost:5186`. |
| `VARIABLE_KEY` | Permanent 32-byte key encoded as 64 hex characters. Required for encrypted variable writes. |
| `APPROVED_SOURCES` | Comma-separated, exact `owner/repo@sha:runtime` entries. Empty denies all builds. Restart the worker after changes. |
| `GITHUB_ACCOUNT_REQUIRED` | `false` for manual public repositories; `true` for verified personal ownership. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | OAuth App credentials for linked-account mode. Keep secrets out of frontend builds. |
| `GITHUB_WEBHOOK_SECRET` | Optional shared signing secret for push deployments in manual mode only. |
| `MONITORING_ENABLED`, `GRAFANA_ADMIN_PASSWORD` | Optional monitoring. See [setup instructions](OPERATIONS.md#optional-monitoring). |
| `TRUST_LOCAL_PROXY` | Leave `false` unless using the trusted single-proxy setup in the operations guide. |

Restart the process that reads a changed setting. When upgrading, preserve `.env`, stop the API and worker, reinstall dependencies, regenerate Prisma Client and apply migrations before restarting.

## Deploy your first app

Start with a public GitHub repository you control. For the simplest example, commit a single file named `index.html` at the root of **your app repository**, not DeployDeck:

```html
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>My first release</title>
  <h1>Hello from DeployDeck!</h1>
</html>
```

1. **Create a project.** Click **New project**, give it a name and open the development environment.
2. **Connect the source.** Enter `owner/repository` or a GitHub HTTPS URL. Click **Load branches**, select a branch and **Save connection**. In [linked-account mode](#per-user-github-accounts), connect GitHub and use the repository picker instead.
3. **Inspect the revision.** Click **Detect runtime**. For this example, expect `static`. Review the source at the displayed commit. Detection suggests a runtime; it does not authorize execution.
4. **Approve the build as the host operator.** Copy the full suggested approval into `APPROVED_SOURCES` in `.env`. Replace the repository and all 40 SHA characters in this example with the values from your console:

   ```dotenv
   APPROVED_SOURCES=example/hello-site@0123456789abcdef0123456789abcdef01234567:static
   ```

   Append additional reviewed entries with commas. Approval applies to the whole worker, not one account. A new commit or different runtime needs its own approval.
5. **Start one worker** in a second terminal at the DeployDeck root. If already running, restart it to load updated approvals.

   ```sh
   npm run worker
   ```

6. **Click Deploy.** Open **Deployment history** and watch the build log. A successful release moves through `QUEUED -> BUILDING -> STARTING -> RUNNING`. Open its generated URL on the Docker host and look for **Hello from DeployDeck!**

To try a second release, change the heading, commit and push to your app repository, then repeat steps 3 to 6. The worker retires the previous container only after the new one passes readiness. If a running app exits or fails three consecutive HTTP checks, the worker removes it. A refused proxy connection leaves health stale instead.

## Supported runtimes

| Runtime | Choose it for | Required entry point or layout |
| --- | --- | --- |
| `static` | A self-contained HTML page | Root `index.html` only; separate CSS, scripts and images are not copied |
| `node` | A Node HTTP server using built-in modules | Root `server.js` only, listening on `0.0.0.0:8080` |
| `vite` | A Vite frontend, optionally with an external API | `index.html`, `package.json` and `package-lock.json` together |
| `fastapi` | A Python API | `requirements.txt` and an importable ASGI application named `app` |
| `fullstack` | A Vite frontend paired with FastAPI | Both layouts; frontend calls relative `/api` paths |

Single-file entries must be regular UTF-8 files no larger than 2 MiB. DeployDeck uses fixed templates, not arbitrary build commands or a repository-provided Dockerfile.

### Multi-file runtime details

- `vite`: looks under `frontend`, `web`, `client`, then the repository root for `package.json` and `index.html`. Requires `package-lock.json`. Node 24 runs `npm ci --ignore-scripts` then Vite with networking disabled for compilation. Nginx serves `dist` with SPA fallback. Default probe: `/`.
- `fastapi`: looks for `requirements.txt` at root, `backend` or `api`. Include FastAPI and Uvicorn and use Python 3.13 compatible wheels. Module candidates are `backend.app`, `backend.main`, `main`, `app`, with an ASGI object named `app`. Default probe: `/openapi.json`. The working copy lives on 64 MiB temporary storage. Changes disappear on removal.
- `fullstack`: builds both images, runs two separately capped containers sharing a network namespace and routes `/api/` to Uvicorn on loopback port 8000 without stripping the prefix. Both `/` and `/api/health` must answer. Use relative `/api` calls. For development bundles the web proxy also replaces literal `http://127.0.0.1:8000/api` and `http://localhost:8000/api` in served JS; avoid integrity hashes on rewritten assets. Logs and measurements combine both services; either exit fails the release.

Override defaults in the app repository's root `deploydeck.json`, for example:

```json
{
  "webRoot": "frontend",
  "apiRoot": ".",
  "output": "dist",
  "module": "backend.app",
  "healthPath": "/api/health"
}
```

Roots are repository-relative, output is web-root-relative, and the module is relative to the Python root. Combined health paths must start with `/api/`. No arbitrary commands, symlinks or submodules. Source archives are capped at 32 MiB. Review all files, Vite plugins and dependencies before approval: compilation executes repository code inside the builder, dependency installs require network, and runtime caps do not cap the Docker builder. Keep credentials out of source. Use `npm run smoke:services` with Compose running, Docker BuildKit, npm, tar and network access to exercise a disposable two-service fixture; this is separate from CI.

## Variables and rollback

Node and Python services snapshot encrypted environment values at submission. Only single-line values are supported. `PORT`, `PATH`, `NODE_OPTIONS`, `NODE_PATH` and names starting with `LD_` are reserved. Static and Vite frontends do not receive secrets. The worker passes values at runtime, not during the build. Docker administrators and the application can read them. Exact-value masking in captured logs cannot protect transformed values; never log secrets. Releases that passed readiness retain encrypted snapshots until their environment is deleted. Rollback restores old values even if subsequently edited or deleted; revoke compromised credentials at their issuer.

To roll back, open **Deployment history**, choose a previously healthy release that is now stopped or failed, and select **Rollback**. Keep its approval and ensure GitHub still serves the commit. Rollback rebuilds the original revision; it does not restore an external database.

## Per-user GitHub accounts

For a trusted group, set `GITHUB_ACCOUNT_REQUIRED=true` in the API environment. The default `false` keeps the original manual public repository form. Do not switch back to manual mode to resolve a login problem: doing so disables ownership checks and restores shared webhook handling.

1. [Register a dedicated GitHub OAuth App](https://github.com/settings/applications/new). For local development use homepage `http://localhost:5186` and callback `http://localhost:5186/github/callback`. For production use the exact HTTPS `WEB_ORIGIN` plus `/github/callback`. This is a dashboard route, not an API route. Serve the SPA fallback and avoid logging callback query strings.
2. Put the app's `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in the API environment only, never in frontend variables or repository settings. Run `npx prisma generate` with the API and worker stopped, then `npm run db:deploy`, rebuild and restart. Missing credentials prevent new connections, not a fallback to manual entry.
3. Sign in to DeployDeck, click **Connect GitHub**, authorize, then open a project and browse your public repositories. Select a repository, load branches and save. Each DeployDeck user links their own GitHub account; disconnect before changing accounts. Disconnecting does not stop queued or running releases or revoke GitHub's OAuth grant. Revoke the grant on GitHub separately if needed.
4. Review and approve each commit and runtime as described below. Linking is not execution approval. Shared push hooks are disabled in this mode, including previously configured hooks. Use manual deployments. Existing workspace roles still govern project access.

The API binds a single-use ten-minute OAuth state and PKCE verifier to the current session in memory. Restarting the API cancels pending connections. It discards the token after reading the authenticated profile, storing only the unique numeric GitHub ID and display login. Public metadata requests use anonymous GitHub limits. Branch discovery, saving, detection, deployment and rollback check the current public repository owner ID, not a typed username. Only personal public repositories are supported, not private, organization or collaborator-only access. This does not sandbox untrusted tenants; keep the console behind a trusted gateway.

## GitHub push deployments

**Manual repository mode only** (`GITHUB_ACCOUNT_REQUIRED=false`).

Set a long, random `GITHUB_WEBHOOK_SECRET` in `.env` and restart the API. This is a single operator-controlled secret for the installation; do not share it with tenants. Forward **only** `POST /api/hooks/github` through a trusted HTTPS endpoint to Nest. GitHub cannot reach localhost directly. Configure a repository webhook for push events with JSON and the same secret. Select a push runtime per environment. Saving or disconnecting the repository resets this setting.

The API verifies `X-Hub-Signature-256` against the raw payload, matches the connected repository and branch, and deduplicates identical deliveries per environment. The default JSON body limit is 100 KiB. Redeliver busy (409) or throttled (429) requests after waiting. Each SHA still requires worker approval. If an unapproved push failed, review it, update approvals, restart the worker and deploy manually.

## Bring your own API and hosting

Open **Environments > Hosting & backend**. These settings are public workspace metadata. Never put tokens or provider credentials here. `PUT .../environments/:environmentId/hosting` saves `provider`, `destination`, `backendUrl` and `customDomain` together. Empty strings clear optional values.

For a hosted backend, save an HTTPS base such as `https://api.example.com/api`, select **React / Vite**, and use `import.meta.env.VITE_API_URL` in the frontend. Allow the deployed browser origin in the API's CORS policy. The URL is pinned when queuing a Vite release, including pushes, and reused on rollback. Fullstack instead uses its paired local API. The management API never requests the supplied URL. DeployDeck cannot infer arbitrary endpoints or change backend authentication.

**Local Docker and cloud publishing are separate.** The Deploy button and enabled GitHub push deployments always run the local worker. Choose a provider, save the settings and download the helper and plan into a trusted directory. Use Node 24. For S3, Firebase Hosting or Railway, put a reviewed, already-built static site in `dist/` beside the downloads. Do not supply a source checkout or secrets. Build with `VITE_API_URL` set if needed. The helper stages a copy and substitutes the same two development API literals as the local proxy. It does not rebuild source or support integrity hashes for rewritten files.

1. Run `node deploydeck-agent.mjs` offline. It checks the plan and build and previews a fixed command. This is a rules-based CLI, not a model or a background daemon.
2. Verify the destination, CLI identity, permissions and costs. Sign in to the relevant provider CLI locally. Run `node deploydeck-agent.mjs --publish` and type the exact target to confirm. Publishing needs a network connection and can overwrite live content. Never publish a plan you did not review.
3. Use an existing S3 bucket (AWS CLI sync without delete), Firebase project (Firebase CLI, default Hosting site only), linked Railway project/environment and website service (Railway CLI), or existing Git-linked Render service (Render CLI triggers its configured branch, **not** local files). For Render configure the build root, output and public Vite variable on the service. Firestore is separate: configure its SDK and database rules in your app; this helper never deploys data or rules.
4. Add your registered domain in the hosting provider console. Follow its ownership verification, DNS and TLS steps; for S3 use CloudFront with a certificate. Saving a hostname is not ownership verification. Check HTTPS and a real API request before switching traffic. Provider deployment logs and rollback remain with the provider.

## Dashboard and monitoring

The workspace refreshes every ten seconds. It counts healthy apps and pending releases and lists the ten newest deployment attempts. Select a row to open its environment. Failed attempts in this list trigger dismissible in-app alerts while the console is open. Dismissals last until the dashboard unmounts; no email or external notifications are sent.

Open an environment to inspect deployment history and manage encrypted variables. Expand a release, switch between build and runtime output, filter lines or pause the view without stopping the app. Logs are bounded snapshots, not an archival stream. The worker captures Docker build progress and refreshes runtime logs during reconciliation. The API checks for changes every two seconds over server-sent events, revalidating the session and project access. Disable response buffering for event streams behind an additional proxy. On connection errors the console falls back to polling; use Refresh deployments to reconnect.

The worker samples running containers with a batched Docker stats call independently of health checks. CPU is a percentage of one core (50% corresponds to the 0.5-core limit). Memory is shown in MiB against the 256 MiB limit. Only the latest sample is stored; the dashboard marks samples older than 30 seconds unavailable rather than reporting zero. The API never contacts Docker.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| npm cannot find the package or dev script | Run commands from the cloned DeployDeck root, not its parent. Install dependencies with `npm ci`. |
| Docker unavailable or API not ready | Start Docker Desktop or Docker Engine. Run `docker compose up -d --wait`, then `docker compose ps`. Check [API health](http://127.0.0.1:3100/api/health) and `npx prisma migrate status`. |
| Windows reports `EPERM` during Prisma generation | Stop the API and worker to release the Prisma engine file, then run `npx prisma generate` again. |
| Sign-in or saves return 403 | Check the browser origin against `WEB_ORIGIN`. For example, `localhost` and `127.0.0.1` are different origins. Check the workspace role too. |
| GitHub connection fails | Verify the callback URL and OAuth credentials. Start a fresh connection after an API restart or a ten-minute timeout. |
| Repository missing | Linked mode lists only personally owned public repositories. GitHub may also rate-limit public requests. |
| Release stays `QUEUED` | Check Redis and start exactly one `npm run worker` process. The API health check does not test the worker. |
| `Source not approved` or `Branch moved` | Review the current commit, compare the full repository, SHA and runtime with the approval, restart the worker and click **Deploy** again. |
| Missing root `index.html` | Static mode packages only a root HTML file. For a nested Vite project, select `vite` and check the lockfile and web root. |
| App starts but fails readiness | Check the runtime log, listening port, probe path and Nginx service. Fullstack needs both the frontend and API to respond. |
| Release URL fails on another computer | `.localhost` refers to the browser's machine. Configure private routing to the Docker host. A saved custom domain does not create DNS records. |

## Self-hosting

Use the [operations guide](OPERATIONS.md) for production builds, HTTPS, service supervision, monitoring, backup and recovery. Serve the built dashboard and proxy `/api/` on the same origin. Put the console behind a private network or authenticated gateway. Do not expose Vite, the Docker API, PostgreSQL or Redis publicly.

**Trust boundary:** use a dedicated development Docker host with trusted sources and users only. The worker has privileged access to the daemon. Applications run as non-root with read-only filesystems, dropped capabilities, 0.5 CPU, 256 MiB memory and 64 PIDs. Apps publish no host ports. They share a network with Nginx and each other, separate from PostgreSQL and Redis. Outbound networking is not isolated, and these controls are not a sandbox for hostile code. Build cache may remain on the host. No public app routing or TLS.

## Project structure

| Path | Contents |
| --- | --- |
| [apps/web](apps/web) | React dashboard and downloadable [publishing helper](apps/web/public/deploydeck-agent.mjs) |
| [apps/api/src](apps/api/src) | NestJS controllers, authentication, GitHub integration, [worker](apps/api/src/worker.ts) and [Docker runner](apps/api/src/runner.ts) |
| [prisma](prisma) | Database schema and versioned migrations |
| [compose.yaml](compose.yaml) and [nginx.conf](nginx.conf) | Local infrastructure and application routing |
| [monitoring](monitoring) | Optional metrics and dashboard configuration |
| [apps/api/test](apps/api/test) and [e2e](e2e) | Jest, Supertest and Playwright tests |
| [scripts](scripts) and [.github/workflows](.github/workflows) | Startup checks, smoke tests and continuous integration |

## Verification

- `npm run lint` runs ESLint over the TypeScript applications, tests and startup scripts.
- Stop the dev servers and worker first. Run `npx playwright install chromium --only-shell` once, then `npm run test:e2e`. Use an isolated migrated development database, local example origin, and a valid `VARIABLE_KEY`. Playwright starts its own servers, exercises the browser against the real API and injects a failed deployment fixture without running repository code. It removes its temporary workspace and account.
- [GitHub Actions](.github/workflows/verify.yml) runs lint, builds, database tests and Chromium on pushes and pull requests using disposable PostgreSQL. It does not deploy, connect to GitHub repositories or require deployment secrets.
- `npm run build` compiles the Nest API and type-checks and bundles React.
- Stop the worker before `npm test` so it cannot consume queued test fixtures. Jest and Supertest use the migrated **development** database. Tests create random accounts and remove their fixtures. Never point them at production.
- `npx prisma migrate status` checks the database against checked-in migrations.
- `GET /api/health` checks PostgreSQL connectivity; it does not report the health of deployed apps.

## API reference

Use the session cookie from registration or login. Send the configured `Origin` and JSON for writes. The API never returns stored variable values.

### Authentication and GitHub

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register`, `/api/auth/login` | Submit `email` and `password` to establish a session |
| GET | `/api/auth/me` | Read the current profile, workspace IDs and roles |
| POST | `/api/auth/logout` | Revoke the current session |
| GET / DELETE | `/api/github` | Check account-linking status or unlink the current user |
| POST | `/api/github/start`, `/api/github/callback` | Start OAuth or exchange the returned code and state |
| GET | `/api/github/repositories?page=1` | List the linked user's public repositories |

### Project API

Relative to `/api/workspaces/:workspaceId/projects`:

| Method | Path | Request / result |
| --- | --- | --- |
| GET | `/` | Projects, connected repositories, environments and variable names only |
| GET | `/overview` | Active and ten most recent deployments with project and environment labels, without logs or variables |
| POST | `/` | `{ "name": "web-app" }`; creates development, staging and production |
| PATCH / DELETE | `/:projectId` | Rename with `{ "name": "new-name" }` or delete with children |
| POST | `/:projectId/branches` | `{ "owner": "octocat", "name": "Hello-World", "page": 1 }`; returns `branches` and `more` |
| PUT / DELETE | `/:projectId/repository` | Same payload plus `branch` to connect or replace; DELETE disconnects |
| PUT | `/:projectId/environments/:environmentId/hosting` | Save provider, destination, backend URL and custom domain |
| POST | `/:projectId/environments` | `{ "name": "preview" }` |
| DELETE | `/:projectId/environments/:environmentId` | Remove environment and its variables |
| PUT | `/:projectId/environments/:environmentId/variables` | `{ "key": "LOG_LEVEL", "value": "info" }`; replaces any existing value |
| DELETE | `/:projectId/environments/:environmentId/variables/:key` | Remove one variable |

Viewers can read the project list. Developers can create and update; only owners can delete or disconnect. Project and environment names are unique within their parent, 1-63 characters, starting with an alphanumeric character. Variable names use letters, digits and underscores, cannot begin with a digit and are limited to 128 characters. Values accept 1-16384 characters without NUL. AES-256-GCM binds each value to the environment ID and key. Values are never returned by the API.

Public GitHub metadata requests are unauthenticated, with 100 branches per page. The API rechecks the selected branch on save. GitHub may rate-limit requests from the same server. Responses include 400 for invalid input or an unknown public branch/repository, 401 for missing sessions, 403 for denied writes, 404 for inaccessible resources, 409 for duplicate names, 429 for local throttling and 502/503 for upstream or configuration errors.

### Deployment API

Relative to `/api/workspaces/:workspaceId/projects/:projectId/environments/:environmentId/deployments`:

- `GET /detect` suggests a runtime and returns the current commit without executing the repository.
- `POST /` with `{ "runtime": "static" }` or any other supported runtime returns 202 and a pinned deployment. One candidate may build alongside the live release (409 if already pending).
- `GET /` returns the latest 15 records plus older running releases with bounded logs, readiness, last check time and failure count. Viewers have read access. Runtime capture uses the last 80 lines and retains up to 8192 characters per log.
- `GET /stream` sends ordered `ids` and `changed` records, including nullable `cpuPercent`, `memoryMiB` and `sampledAt`. The initial event includes all visible records; heartbeats can have an empty `changed` list.
- `PUT /push` with a supported runtime or `off` configures automatic deployment in manual mode.
- `POST /:id/rollback` rebuilds a previously healthy stopped or failed release from its original SHA and encrypted snapshot. The commit must still be available from GitHub and approved. Base image tags may change; this is not byte-identical image restoration.
- `POST /:id/stop` with `{}` returns 202 for cancellation or a stop request. Developers and owners can start and stop workloads.

### Implementation notes

- [API](apps/api/src): registration creates the user, owner membership, workspace, audit event and session in a transaction. Passwords use salted scrypt. Only a digest of the seven-day session token is stored. The HTTP-only cookie is restricted to `/api` and requires HTTPS in production mode. Logout revokes it server-side.
- [Web](apps/web/src): same-origin login and project management for the first membership. There is no team management yet.
- [Schema](prisma/schema.prisma): PostgreSQL is the source of truth for queued work, build results and deployment state. Partial unique indexes enforce one candidate and one non-retiring live release per environment.
- [Worker](apps/api/src/worker.ts): reconciles pending and running work independently of Nest. The [runner](apps/api/src/runner.ts) owns Git and Docker operations. The management API must never execute repositories or mount the Docker socket.

## Contributing

1. Fork the repository, create a focused branch and follow the [local setup](#local-development).
2. Add tests for behavior changes and update the relevant documentation. Keep credentials and generated artifacts out of commits.
3. Run the [verification checks](#verification) against a development database. Open a pull request describing the change, how you tested it and any required migrations. Include screenshots for dashboard changes.

[Back to top](#deploydeck)
