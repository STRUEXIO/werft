# Werft

**Open source** · [AGPL-3.0-only](LICENSE) · [Deutsch](README.de.md) · [Self-host](#run-locally) · [Security](SECURITY.md)

**A project workspace for your team and your clients.** Assign tasks, write briefs together and share selected files with guests. Keep internal plans private. The interface is available in English and German.

![Harbour exhibition board with open tasks and an exhibition text awaiting proofreading](docs/images/en-board.png)

[Run with Docker Compose](#run-locally) · [All features](docs/features.md) · [Operations guide](docs/operations.md) · [User manual](docs/index.md)

## Inside a project

The museum is preparing a harbour exhibition. The team needs to confirm image rights, print entrance signs and review the exhibition text before opening day.

### Project overview

Open the overview to see the poster decision waiting for you, jump to the pinned exhibition text and check progress across the team.

![Harbour exhibition overview with a pending decision and pinned task](docs/images/en-overview.png)

### From a checklist to a decision

| Task details | Approvals |
| --- | --- |
| [![Exhibition text with an assignee, deadline and print checklist](docs/images/en-task.png)](docs/images/en-task.png) | [![A pending decision about which poster to print](docs/images/en-approvals.png)](docs/images/en-approvals.png) |
| Check captions and opening hours before sending the proof to design. | Open the pending poster decision and record which design goes to print. |

[Learn how to share selected work with guests](docs/handbook/21.en.md)

<details>
<summary>See the project timeline</summary>

![Timeline of exhibition tasks from image rights to opening night](docs/images/en-timeline.png)

</details>

Werft is also available as a [hosted subscription from STRUEX](https://werft-app.de/en/pricing).

## Run locally

Use Docker Compose v2 or newer, curl and OpenSSL. The stack pulls `ghcr.io/struexio/werft:0.376.1` for Linux AMD64 or ARM64. No GitHub account or local build is required.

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

### Portainer and other Compose stacks

Use [docker-compose.yml](docker-compose.yml) from this repository for a Docker Standalone stack. Paste the file into the stack editor or use the Git repository with this file at its root. The app pulls the published image directly.

- Set `WERFT_URL` to your external HTTPS origin. Generate `WERFT_SECRET` with `openssl rand -hex 48`. Run `openssl rand -hex 32` twice for separate `DB_PASSWORD` and `WERFT_PLAN_KEY` values. Keep them across updates.
- Leave `WERFT_IMAGE` unset for the version in the file. To track the newest stable release, set `WERFT_IMAGE=ghcr.io/struexio/werft:latest` and pull the image again when redeploying.
- The host port listens on loopback only. Use a reverse proxy on the host with WebSocket support, or attach a containerized proxy to the stack network and forward to `app:3000`. Find the initial setup key in the private app logs.

### Change the host port

Set `WERFT_PORT=9080` in your stack variables or `.env` and redeploy. This maps `127.0.0.1:9080` to container port `3000`. Update a host proxy's upstream to `http://127.0.0.1:9080`. Set `WERFT_URL` to the address users open, including a nonstandard public port if needed (for example `https://werft.example.com:8443`). For local use without a proxy, set `WERFT_URL=http://localhost:9080`.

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
