# DeployDeck

Deploy public GitHub repositories to your own Docker host. The dashboard lets you manage environments, follow build logs, check app health and roll back to a previous release.

**Stack:** React, TypeScript, Vite, NestJS, PostgreSQL, Prisma, Redis, BullMQ, Docker and Nginx.

[Setup](#local-development) / [Deploy an app](#deploy-an-app) / [GitHub accounts](#github-accounts)

## Local development

Install Git, Node.js 24, npm 11 and Docker with Compose. Start Docker, then run:

```sh
git clone https://github.com/er-ishita/Deploy-Deck.git
cd Deploy-Deck
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Paste the generated key into `VARIABLE_KEY` in `.env`. Keep it safe. Changing it makes saved environment variables unreadable.

```sh
npm ci
docker compose up -d --wait
npx prisma generate
npm run db:deploy
npm run dev
```

Open [localhost:5186](http://localhost:5186) and create an account. Keep the console private: anyone who can reach it can register.

## Deploy an app

1. Create a project, enter `owner/repo`, load the branches and save your selection.
2. Choose an environment and click **Detect runtime**. Supported runtimes: `static`, `node`, `vite`, `fastapi` and `fullstack`.
3. Review the commit. Copy the suggested `owner/repo@full-commit-sha:runtime` entry into `APPROVED_SOURCES` in `.env`. Separate multiple approvals with commas.
4. Run `npm run worker` in a second terminal from the project root. Restart the worker whenever approvals change.
5. Click **Deploy**. Follow the build log in **Deployment history** and open the release URL once it shows `RUNNING`.

For a first test, use a standalone `index.html` at the repository root. If your frontend needs a Vite build, choose `vite` instead of `static`.

## GitHub accounts

By default, you enter public repositories manually. To restrict users to their own public repositories, [register a GitHub OAuth app](https://github.com/settings/applications/new) with callback URL `http://localhost:5186/github/callback`.

Set `GITHUB_ACCOUNT_REQUIRED=true`, `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env`. Restart the API and click **Connect GitHub**. Each commit still needs operator approval.
