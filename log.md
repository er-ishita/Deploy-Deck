# DeployDeck development log - 2026-12-21

## Phase 1: foundation

- Initialized React/Vite and NestJS npm workspaces. Added local PostgreSQL 16 via Docker Compose and applied the initial Prisma migration.
- Added registration, sign-in, logout, session restoration, workspace ownership and membership-scoped project reads. Registration records workspace creation in the audit log.
- Added a responsive account interface and an empty workspace backed by the API. Chose port 5186 because another local service uses 5173. Added an API readiness check before launching Vite.

## Verification

- PostgreSQL reported healthy and Prisma reported the migration up to date. Both workspaces built successfully.
- Jest/Supertest: two integration tests passed against PostgreSQL, including rejection of invalid input, invalid origins, duplicate accounts, expired or revoked sessions and cross-workspace reads.
- Browser: registered a temporary user, reloaded the workspace, signed out, signed back in and signed out again. Verified no remaining sessions for the test user, then removed the fixture.
- Checked the readiness script against the running API. No repository was connected, built or deployed. Project creation and GitHub integration are Phase 2.

## Phase 2: project management

- Added workspace-scoped project creation, rename and deletion, public GitHub branch discovery and connection, and environment and variable management. New projects start with development, staging and production. No migration was needed.
- Restricted mutations by role, recorded audit events transactionally and encrypted variables with AES-256-GCM. The API returns names only. Documented the local key and API in [README.md](README.md).
- Both workspaces built. All five Jest/Supertest tests passed against PostgreSQL, including parent scoping, role checks, validation, mocked GitHub branch verification and an authenticated decryption check.
- Browser: created a project, loaded live branches from octocat/Hello-World, saved the test branch, added a preview environment and variable, and verified persistence after reload. Checked URL validation and horizontal fit at 375px, renamed and deleted the project, signed out and removed the test account. Confirmed no remaining fixture projects or sessions before cleanup.
- No repository code was executed. Private repository access, builds and deployment remain out of scope for this phase.
