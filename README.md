# DeployDeck

Self-hosted application management, currently at **Phase 1: foundation**. Register, sign in and access a private personal workspace. The project list reads PostgreSQL; project creation, GitHub integration and deployment are not available yet.

## Local development

Use Node.js 24, npm 11 and Docker with Compose. Run in this directory, not the parent repository:

```powershell
Copy-Item .env.example .env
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
- [Web](apps/web/src): same-origin login, registration and membership-scoped project list. The initial UI uses the first membership. There is no team management yet.
- [Schema](prisma/schema.prisma): includes future repository, environment, build, deployment and routing records. These tables do not implement the deployment engine.
- Next: project management, GitHub branches and encrypted environment configuration. Later, a separate restricted runner will consume queued jobs. The management API must never execute repositories or mount the Docker socket.
