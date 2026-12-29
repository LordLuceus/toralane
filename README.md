# Toralane

An agent-first Kanban board: people use the web UI, agents use the MCP server, and both go through one service layer with the same accounts and permissions. The full design is in [SPEC.md](SPEC.md).

**Status: phase 1 (Core) of the delivery plan in SPEC §12.**

## What phase 1 includes

- **Data model:** accounts, projects, columns with the seven categories (including `review`), tasks, labels, comments, grants, personal access tokens.
- **Roles and grants:** admin, manager, member, with `read`/`write` grants per project. The permission matrix in SPEC §5.2 is covered by tests.
- **Service layer:** every operation is defined once (input schema, access, handler) and reused by all three adapters.
- **MCP server** at `/mcp` (stateless Streamable HTTP, MCP 2026-07-28): `whoami`, `list_projects`, `get_project`, `search_tasks`, `get_task`, `create_task`, `update_task`, `move_task`, `add_comment`, `edit_comment`, `delete_comment`, `archive_task`, `restore_task`, `manage_project`, `manage_access`, `get_release_notes`.
- **REST API** at `/api/v1`, mirroring the same operations.
- **Web UI:** everything the MCP and REST surfaces can do. Sign-in and first-run setup, project list, board with drag-and-drop, a "Move to…" menu, keyboard moves and filters kept in the address, the same tasks as a sortable list (`?view=list`), task panel, task search, project settings (details, columns, labels, archive), people (a searchable, filterable table of accounts, and a page per account for its role, project access, password, two-factor reset and tokens), your own tokens, two-factor authentication with an authenticator app and recovery codes (required for admins), and a "What's new" dialog that opens once per account after each update, with a page that lists every version.

Later phases add dependencies, subtasks, milestones, reviewers, the self-approval rule, notifications, `claim_task`, `next_tasks`, `get_updates`, live updates and activity (P2), then attachments, the Projects and Access areas, OAuth, rate limits and the audit log (P3).

## Getting started

Requires Node 24 and PostgreSQL.

```bash
pnpm install
cp .env.example .env          # set DATABASE_URL and BETTER_AUTH_SECRET
createdb toralane && createdb toralane_test
pnpm db:migrate            # Toralane tables, then Better Auth's `auth` schema
pnpm dev                   # http://localhost:3000
```

The first visit shows a setup form that creates the first admin. After that, admins create accounts: there is no public sign-up.

### Development database with Docker Compose

To run PostgreSQL 18 in Docker and the app on the host, set `DEV_POSTGRES_PASSWORD` in `.env` to a random hex string and use the same password in `DATABASE_URL=postgres://toralane:PASSWORD@127.0.0.1:5432/toralane`. Start the database with `docker compose -f compose.dev.yaml up -d --wait db`. The password initializes the volume on first use.

To restore a custom-format dump into a **new, empty** database before running migrations, use the container's PostgreSQL tools:

```bash
docker compose -f compose.dev.yaml exec -T db pg_restore --single-transaction --no-owner --no-acl -U toralane -d toralane < backup.dump
```

Use PostgreSQL 18 client tools on the host for `pnpm db:backup` and `pnpm db:migrate`. Start the app with `pnpm dev`. Running `docker compose -f compose.dev.yaml down` keeps the development data in its own named volume.

| Script                                        | Purpose                                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| `pnpm dev`                                    | Dev server with SSR                                                               |
| `pnpm build` / `pnpm start`                   | Production build and Node server                                                  |
| `pnpm test`                                   | Vitest: service layer, REST and MCP against `toralane_test`, plus component tests |
| `pnpm test:e2e`                               | Playwright: builds, then drives every page in a browser (see Browser tests)       |
| `pnpm format` / `pnpm format:check`           | oxfmt: rewrite files, or only verify them                                         |
| `pnpm lint` / `pnpm typecheck`                | oxlint over the whole repo, and `tsc`                                             |
| `pnpm check`                                  | Format check, lint and typecheck in one go                                        |
| `pnpm db:migrate`                             | Run migrations                                                                    |
| `pnpm db:codegen`                             | Regenerate `src/core/db/types.gen.ts` after a migration                           |
| `pnpm project:export` / `pnpm project:import` | Move one project between instances (see Deploying)                                |

Checks run in two places:

- **Before each commit:** a git hook (`.githooks/pre-commit`) runs `pnpm check` and stops the commit if it fails. A second hook (`.githooks/commit-msg`) requires the message to name its task in square brackets, for example `[TL-22] Add the formatter`. A fresh `pnpm install` switches the hook on; in an existing checkout run `pnpm prepare` once.
- **On GitHub:** `.github/workflows/ci.yml` checks that every new commit message has a task key, then runs the format check, lint, typecheck, tests (against a Postgres service), a production build and the browser tests on every push to `master` and every pull request.

The package manager is [pnpm](https://pnpm.io), pinned by the `packageManager` field (run `corepack enable pnpm` once to get it). Its settings are in `pnpm-workspace.yaml`:

- `minimumReleaseAge: 4320`: a version can only be installed once it has been published for three days, transitive dependencies included. If you need a newer one urgently, list it under `minimumReleaseAgeExclude`.
- Dependencies can't run build scripts or install agent skills unless approved there. When an install stops on a new request, review it with `pnpm approve`.

`pnpm db:migrate` first backs the database up with `pnpm db:backup` (to `~/toralane-backups`, newest 30 kept; set `BACKUP_DIR` to change it). To restore: `pg_restore --clean --if-exists -d "$DATABASE_URL" <file>`.

Tests use the database in `TEST_DATABASE_URL` (default `postgres://toralane@127.0.0.1:5432/toralane_test`) and truncate it between tests. They refuse to run unless the database name ends in `_test`.

### Browser tests

`pnpm test:e2e` builds the app, starts it on port 3200 and drives it in headless Chromium with [Playwright](https://playwright.dev). The tests are in `e2e/`, one file per page. They cover what the user does and what a screen reader is told: headings, names, where focus goes, what is announced, and [axe](https://github.com/dequelabs/axe-core) checks of every page in light, dark and phone layouts.

- **First time:** `pnpm exec playwright install chromium-headless-shell` downloads the browser.
- **Database:** every run drops and recreates `toralane_e2e` (set `E2E_DATABASE_URL` to change it; the name must end in `_e2e`). No other database is touched.
- **One test:** `pnpm exec playwright test task-panel -g "priority"` (after `pnpm build`; the tests run the build, not the source).
- **Slow connection:** `E2E_SLOW=300 pnpm exec playwright test` delays every write by 300 ms. Answers that arrive after the page has already changed are where focus gets lost, and the dev machine is too fast to show it.
- **When a test fails:** `e2e/.results/<test>/error-context.md` holds the page as a screen reader would see it at that moment, next to a trace for `pnpm exec playwright show-trace`.
- **Writing one:** `e2e/world.ts` has the shared accounts (an admin, a writer, a reader, an agent), a `project` fixture that gives each test its own project, and `rest()` for arranging data or changing it "from elsewhere" while a page is open. Find things the way a user would: by role, label and text.

The automated checks don't replace listening to a page with a screen reader.

## Connecting an agent

Create a token on the **Account** page (or `POST /api/v1/tokens`). For an agent that should not share your permissions, have an admin create a dedicated account and token:

```bash
curl -X POST $TORALANE/api/v1/accounts -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"username":"build-bot","name":"Build bot","is_agent":true}'
curl -X PUT $TORALANE/api/v1/accounts/build-bot/grants/WEB -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"level":"write"}'
curl -X POST $TORALANE/api/v1/tokens -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"CI agent","username":"build-bot"}'
```

Then point an MCP client at `https://your-host/mcp` with `Authorization: Bearer <token>`, or use the stdio wrapper for local clients:

```bash
TORALANE_URL=https://your-host TORALANE_TOKEN=toralane_pat_... node scripts/mcp-stdio.mjs
```

`/mcp` and `/api/v1` accept bearer tokens only, never the browser session cookie.

## REST API

| Method and path                                                       | Operation                                                                                                                        |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /whoami`                                                         | `whoami`                                                                                                                         |
| `GET /release-notes`                                                  | `get_release_notes`: the running version and what changed in each (`?since=0.1.0` for newer ones only)                           |
| `GET /projects`, `POST /projects`                                     | `list_projects` (`text` in the query string), create project                                                                     |
| `GET`, `PATCH`, `DELETE /projects/:project`                           | `get_project`, update, archive                                                                                                   |
| `POST /projects/:project/restore`                                     | Restore an archived project (`GET /projects?include_archived=true` lists them)                                                   |
| `GET /projects/:project/board`                                        | Whole board in one read                                                                                                          |
| `POST /projects/:project/columns`, `PATCH`/`DELETE …/columns/:column` | Configure columns                                                                                                                |
| `POST /projects/:project/labels`, `PATCH`/`DELETE …/labels/:label`    | Configure labels                                                                                                                 |
| `GET /tasks`, `POST /tasks`                                           | `search_tasks` (filters, `limit` and `cursor` or `page` in the query string), `create_task`                                      |
| `GET`, `PATCH`, `DELETE /tasks/:task`                                 | `get_task`, `update_task`, `archive_task`                                                                                        |
| `POST /tasks/:task/move`, `POST /tasks/:task/comments`                | `move_task`, `add_comment`                                                                                                       |
| `PATCH /tasks`, `POST /tasks/move`, `POST /tasks/archive`             | `update_task`, `move_task`, `archive_task` for several tasks: `tasks` in the body, a result per task                             |
| `PATCH`, `DELETE /comments/:comment`                                  | `edit_comment` (author only), `delete_comment` (author, manager or admin); the id is in `get_task`'s comments                    |
| `POST /tasks/:task/restore`                                           | `restore_task`                                                                                                                   |
| `GET /accounts`, `POST /accounts`                                     | List accounts a page at a time (`text`, `role`, `is_agent`, `active`, `limit`, `cursor` in the query string), create one (admin) |
| `GET`, `PATCH /accounts/:username`                                    | One account with its grants; set its role or `active`, or change its `name` or `email` (admin)                                   |
| `PUT`, `DELETE /accounts/:username/grants/:project`                   | Grants (admin)                                                                                                                   |
| `POST /accounts/:username/password`                                   | Set a person's password (admin)                                                                                                  |
| `POST /account/password`                                              | Change your own password (`current_password`, `new_password`)                                                                    |
| `PATCH /account`                                                      | Change your own `name`, or your `email` with `current_password`                                                                  |
| `GET`, `POST /account/two-factor`                                     | Whether two-factor authentication is on; start setting it up (`current_password` if it is on)                                    |
| `POST /account/two-factor/confirm`                                    | Turn it on with a `code` from the app; answers with the recovery codes                                                           |
| `POST /account/two-factor/disable`, `…/recovery-codes`                | Turn it off (`current_password`, not for admins); replace the recovery codes                                                     |
| `POST /accounts/:username/two-factor/reset`                           | Turn off a person's two-factor authentication (admin)                                                                            |
| `GET /tokens`, `POST /tokens`, `DELETE /tokens/:id`                   | Personal access tokens                                                                                                           |

Errors use the fixed codes in SPEC §6.4 with the body `{ "error", "message", "current"? }`. Creating a task or adding a comment accepts an `Idempotency-Key` header, so a retry doesn't repeat it; other routes ignore the header.

## Deploying

Production runs from a Docker image: the `Dockerfile` builds it in stages (compile, production dependencies, runtime) and `compose.yaml` runs it next to PostgreSQL.

### First-time server setup

The server needs Docker with the compose plugin, and a reverse proxy that provides HTTPS and forwards to `127.0.0.1:3000`.

1. Make a folder for Toralane on the server (for example `/srv/toralane`) and copy `compose.yaml` and `.env.production.example` into it, the latter as `.env`.
2. Fill in `.env`: `APP_URL` (the public address), `BETTER_AUTH_SECRET` and `POSTGRES_PASSWORD`.
3. Run `docker compose up -d`. The app applies database migrations each time it starts, then serves.
4. Open the site: the first visit shows the setup form that creates the first admin. Whoever gets there first becomes the admin, so limit access in the reverse proxy until you have done this.

Without a published image yet, `docker compose up -d --build` builds one from a checkout instead.

### Releases

Before publishing a release, add its entry at the top of `src/core/release-notes.json`: the version without the `v`, the date, and the changes people will notice, as whole sentences with the most noticeable first. The app takes its version from the newest entry and shows that entry's changes once to every account in the "What's new" dialog; agents read the same file with `get_release_notes`. The release tag must be `v` plus that version (`v0.2.0`, or `v0.2.0-rc.1` for a pre-release).

Publishing a GitHub release runs `.github/workflows/release.yml`, which:

1. checks that the release notes have an entry for the tag, and stops if they don't;
2. builds the image and pushes it to `ghcr.io/lordluceus/toralane` under the release tag (and `latest`);
3. copies `compose.yaml` to the server over SSH;
4. backs the database up to `backups/before-<tag>.dump` in the Toralane folder (the newest 30 are kept);
5. sets `TORALANE_VERSION` in the server's `.env` to the tag, pulls the image and restarts, waiting until the app is healthy.

Pre-releases are built and pushed but not deployed. The deploy job needs these repository settings (Settings, Secrets and variables, Actions):

| Name                 | Kind     | Value                                                                           |
| -------------------- | -------- | ------------------------------------------------------------------------------- |
| `DEPLOY_HOST`        | secret   | Server hostname or address                                                      |
| `DEPLOY_USER`        | secret   | SSH user that may run `docker compose` in the Toralane folder                   |
| `DEPLOY_SSH_KEY`     | secret   | Private key for that user (a key made only for deploys)                         |
| `DEPLOY_KNOWN_HOSTS` | secret   | The server's host key line: the output of `ssh-keyscan -p <port> <DEPLOY_HOST>` |
| `DEPLOY_PATH`        | variable | The Toralane folder on the server, e.g. `/srv/toralane`                         |
| `DEPLOY_PORT`        | variable | Optional: the server's SSH port, when it isn't 22                               |

The job runs in a GitHub environment named `production`, so you can require a manual approval there. If the image is private, run `docker login ghcr.io` once on the server with a token that can read packages.

To restore a backup: `docker compose exec -T db pg_restore -U toralane --clean --if-exists -d toralane < backups/<file>.dump`.

### Nightly backups to R2

The files in `deploy/backup` back the database up to a private Cloudflare R2 bucket every night at 02:30 UTC. Each run checks that the dump is readable, uploads it, compares the uploaded copy with the original, and then deletes all but the newest 30. Nothing sends an alert when a run fails: check with `systemctl status toralane-backup`.

The scripts expect Toralane in `/srv/toralane`. To install them on a server, you need `rclone`, and an R2 API token with Object Read & Write permission for that one bucket. From a checkout on the server:

```bash
sudo install -m 755 deploy/backup/toralane-backup deploy/backup/toralane-backup-keys /usr/local/sbin/
sudo install -m 644 deploy/backup/toralane-backup.service deploy/backup/toralane-backup.timer /etc/systemd/system/
sudo /usr/local/sbin/toralane-backup-keys       # asks for the R2 details, saves them to /etc/toralane-backup.env
sudo systemctl daemon-reload
sudo systemctl enable --now toralane-backup.timer
sudo systemctl start toralane-backup            # make the first backup now
```

To restore one, run this on the server. It replaces everything in the database with the backup's contents, or changes nothing if it fails:

```bash
sudo /usr/local/sbin/toralane-backup            # back up the current state first, if there is any
sudo /usr/local/sbin/toralane-backup list
sudo /usr/local/sbin/toralane-backup get <name>.dump /root/restore.dump
sudo -s
cd /srv/toralane
docker compose stop app
docker compose up -d --wait db
docker compose exec -T db pg_restore -U toralane --clean --if-exists --single-transaction -d toralane < /root/restore.dump
docker compose up -d --wait
rm /root/restore.dump
```

The backups don't include the server's `.env`. With a new `BETTER_AUTH_SECRET`, everyone has to sign in again, and codes from authenticator apps stop working: people with two-factor authentication sign in with a recovery code and set it up again, or an admin resets it for them.

### Moving a project between instances

`pnpm project:export <KEY>` writes one project (columns, labels, tasks, comments, grants) to a JSON file in `~/toralane-backups`. People are included as usernames only: no passwords, tokens or email addresses.

To import it into a production instance, first create accounts there with the same usernames, then:

```bash
docker compose exec -T app node dist/scripts/import-project.mjs - < TL-export.json
```

The import is all or nothing and never overwrites: the project key must be free. Add `--create-accounts` to create missing people as deactivated placeholders instead of stopping. Outside Docker the same thing is `pnpm project:import <file>`.

## Architecture

```
src/core/            Framework-free service layer: the only place authorisation and validation happen
  operations/        One definition per operation: Zod input, access level, MCP hints, handler
  access.ts          Role and grant resolution
  release-notes.json What changed in each version, newest first: the app's version and its "What's new"
  db/                Kysely client, hand-written migrations, generated table types
src/server/          Adapters: Better Auth, the REST route table and MCP endpoint (http.ts), process wiring
src/lib/             The web UI's server functions (api.ts) and client-side actions (mutations.ts)
src/routes/          Pages (file-system routing)
src/components/      Board, task panel, live-region announcer, Markdown
scripts/             Migrations and the stdio MCP wrapper
test/harness.ts      Test database and a world of accounts covering every role and grant
e2e/                 Browser tests (Playwright), one file per page; world.ts has the shared accounts and helpers
```

### Adding a feature

1. Add a migration in `src/core/db/migrations/`, list it in `db/client.ts`, and run `pnpm db:migrate && pnpm db:codegen`.
2. Write the tests, then define the operation with `defineOperation` in `src/core/operations/` and add it to the list in `src/core/index.ts`. Set `mcp: true` and it becomes an MCP tool.
3. Add a line to the route table in `src/server/http.ts` for REST.
4. Add it to the UI: a server function in `src/lib/api.ts` (writes wrapped in `src/lib/mutations.ts`) and the page or control that uses it. This step is not optional: anything one surface can do, every surface must be able to do.
5. Add a browser test in `e2e/` for what the user does with it, including where focus goes and what is announced.

Authorisation never goes in an adapter: check access with `requireProject` / `requireRole` inside the operation.

## Stack notes

- Solid 2.0 with `@solidjs/vite-plugin`, `@solidjs/router` 2, Kobalte 2, Tailwind 4, Kysely + `pg`, Better Auth, Zod 4, `@modelcontextprotocol/server` v2.
- `@dnd-kit/solid` does not support Solid 2 yet, so the board uses `@dnd-kit/dom` directly (the fallback in SPEC §14.2).
- [AGENTS.md](AGENTS.md) carries the Solid 2.0 primer for coding agents. Read it before touching UI code.
