# DeployDeck

Self-hosted application management, currently at **Phase 2: project management**. Create projects, select a public GitHub repository and branch, and configure encrypted variables for each environment. Builds and deployments are not available yet.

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

## Verification

- `npm run build` compiles the Nest API and type-checks and bundles React.
- `npm test` runs Jest and Supertest against the configured, migrated **development** database. Tests create random accounts and remove their fixtures. Never point them at production.
- `npx prisma migrate status` checks the database against checked-in migrations.
- `GET /api/health` checks PostgreSQL connectivity; it does not report the health of deployed apps.

## Boundaries

- [API](apps/api/src): registration creates the user, owner membership, workspace, audit event and session in a transaction. Passwords use salted scrypt. Only a digest of the seven-day session token is stored. The HTTP-only cookie is restricted to `/api` and requires HTTPS in production mode. Logout revokes it server-side.
- [Web](apps/web/src): same-origin login and project management for the first membership. There is no team management yet.
- [Schema](prisma/schema.prisma): project writes and audit events commit together. Build, deployment and domain tables are reserved for later phases.
- Next: a separate restricted runner for queued builds. The management API must never execute repositories or mount the Docker socket.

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
