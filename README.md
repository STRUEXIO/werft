# Werft

**Open source** · [AGPL-3.0-only](LICENSE) · [Deutsch](README.de.md) · [Self-host](#run-locally) · [Security](SECURITY.md)

**A project workspace for your team and your clients.** Assign tasks, write briefs together and share selected files with guests. Keep internal plans private. The interface is available in English and German.

![Werft board for a museum website relaunch, with columns for open tasks, work in progress, review and completed tasks](.github/screenshots/board.png)

[Try the demo](https://cloud.struex.com/werft/demo) · [Run with Docker Compose](#run-locally)

## Inside a project

The museum team is relaunching its website. The board shows who is writing copy, which designs need approval and what is ready to publish. The screenshots use German demo data.

### Project overview

See project progress, outstanding decisions and feedback on the latest homepage draft.

![Project overview with progress, pinned tasks and open feedback](.github/screenshots/overview.png)

### Task details and guest access

| Team view | Guest view |
| --- | --- |
| [![Task with a formatted brief, priority and assignee](.github/screenshots/task.png)](.github/screenshots/task.png) | [![Guest workspace with shared tasks and a review request](.github/screenshots/guest.png)](.github/screenshots/guest.png) |
| Write the brief, assign responsibility and link related tasks. | Share a draft for review while keeping internal planning private. |

<details>
<summary>See the project timeline and dependencies</summary>

![Werft timeline showing tasks, milestones and dependencies](werft-timeline.webp)

</details>

Werft is also available as a [hosted subscription from STRUEX](https://werft-app.de/en/pricing).

## Run locally

Use Docker Compose v2 or newer, curl and OpenSSL. The stack pulls `ghcr.io/struexio/werft:0.376.0` for Linux AMD64 or ARM64. No GitHub account or local build is required.

```sh
mkdir werft && cd werft || exit 1
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/STRUEXIO/werft/main/docker-compose.yml
(
  set -euC
  umask 077
  secret=$(openssl rand -hex 48)
  password=$(openssl rand -hex 32)
  plan=$(openssl rand -hex 32)
  printf 'WERFT_URL=http://localhost:8080\nWERFT_SECRET=%s\nDB_PASSWORD=%s\nWERFT_PLAN_KEY=%s\n' "$secret" "$password" "$plan" > .env
)
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs app
```

For upgrades, back up your installation, set `WERFT_IMAGE=ghcr.io/struexio/werft:VERSION` in your existing `.env` with the desired release number, then run `docker compose pull && docker compose up -d`. Keep your existing secrets and volumes.

To build from a source checkout, run `sh tools/init-env.sh` once if you need a new `.env`, then `docker build -t werft:local .` and `WERFT_IMAGE=werft:local docker compose up -d`.

The server defaults to English for email and messages without a user preference. To change the server default to German, set `WERFT_LANGUAGE=de` in `.env`. The web interface uses the saved language or the first supported browser language and falls back to English.

Open http://localhost:8080 and use the setup key from the private log to create the first account. Keep the generated .env file private and backed up. The script refuses to overwrite an existing file. For a public installation set WERFT_URL to the external HTTPS origin before starting. Proxy WebSockets and HTTP to the loopback port. Read [.env.example](.env.example) for settings. Only configure integrations you intend to use. Back up the database, uploaded files and secrets off-host and test restoration before upgrades. Local backup volumes alone do not protect against host loss.

## Develop

Use Node 22.24 or newer in the 22 line, pnpm 10.28.0 and PostgreSQL 16. The integration suite resets the test schema. Only use a disposable test database.

```sh
corepack enable
pnpm install --frozen-lockfile
docker compose -f docker-compose.dev.yml up -d
WERFT_TEST_DATABASE_URL=postgres://werft:werft@127.0.0.1:5433/werft_test pnpm check
node tools/source.mjs
DATABASE_URL=postgres://werft:werft@127.0.0.1:5432/werft pnpm dev
```

The workspace contains apps/web (React), apps/server (Hono), packages/contracts and packages/domain. See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md).

## Source and credits

Werft is licensed under [AGPL-3.0-only](LICENSE). If you modify Werft and let users interact with it over a network, prominently offer those users the corresponding source of your version at no charge under section 13. The Docker build includes a source download in Help and in the page footer. For manual builds run `node tools/source.mjs` before building. Keep SOURCE.txt complete for your version. Do not put credentials in any listed file. Dependency declarations are in [dependencies.json](dependencies.json) and collected notices in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Third-party work retains its own terms. See [changes](CHANGES.md).
