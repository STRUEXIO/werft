# Running Werft

[Deutsch](operations.de.md) · [Installation](../README.md#run-locally) · [Compose](../docker-compose.yml) · [Settings](../.env.example) · [All features](features.md) · [User manual](index.md)

## First installation

Use one Docker Standalone stack per installation. The public Compose file pulls a prebuilt Linux image for AMD64 or ARM64, PostgreSQL and a backup service. Use Docker Compose v2 or the Portainer stack editor. No source checkout or registry login is required.

1. Copy the linked Compose file. In Portainer, create a stack and paste it into the web editor. Alternatively select the public Git repository and use `docker-compose.yml` at its root.
2. Enter the variables below as stack variables or save them in a private `.env` next to the file. Generate each secret separately. Keep an encrypted copy away from the server.
3. Deploy the stack. With the CLI, run `docker compose config --quiet`, then `docker compose pull` and `docker compose up -d --wait`.
4. Read the initial setup key in the private app logs. Open the configured URL and create the first account. Keep logs containing keys private.

| Variable | Example or generation command |
| --- | --- |
| `WERFT_URL` | `https://werft.example.com` |
| `WERFT_SECRET` | `openssl rand -hex 48` |
| `DB_PASSWORD` | `openssl rand -hex 32` |
| `WERFT_PLAN_KEY` | `openssl rand -hex 32` |
| `WERFT_LANGUAGE` | Optional, `en` or `de` |
| `WERFT_PORT` | Optional host port, default `8080` |

Enter the generated values, not the command text. Keep existing keys and database credentials across redeployments. If a previous installation derives its calendar key from the main secret, keep that configuration.

## Ports and HTTPS

The default binding is `127.0.0.1:8080`. Set `WERFT_PORT=9080` to use `127.0.0.1:9080` and redeploy. The container still listens on port 3000.

| Access | WERFT_URL | Proxy target |
| --- | --- | --- |
| Local browser on the server | `http://localhost:9080` | None |
| HTTPS proxy on the host | `https://werft.example.com:8443` | `http://127.0.0.1:9080` |
| Proxy on the same Docker network | `https://werft.example.com` | `http://app:3000` |

Configure the external listener and TLS certificate at the proxy. Forward the original host and protocol and allow WebSocket upgrades for `/api/ws` and `/api/s/<token>/collab`. Keep PostgreSQL internal. Changing the host port alone does not publish Werft on the network.

## Updates

Back up first. The default image is pinned in Compose. To choose another release, set `WERFT_IMAGE` to the complete image reference from the release. To follow the current stable release, set `WERFT_IMAGE=ghcr.io/struexio/werft:latest`. A running container keeps its existing image until you pull and redeploy.

In Portainer, enable image re-pulling when updating the stack. With the CLI, use the same project directory and project name.

```sh
docker compose pull app
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:9080/api/health/ready
```

Replace 9080 with your host port. Check the reported version, sign in and open an existing attachment.

## Backups and recovery

The backup service writes PostgreSQL dumps and file archives on startup and daily at 02:30 (Europe/Berlin by default). Local retention defaults to 14 days. Check `docker compose logs --tail=30 backup`. Copy a matching pair to a separate protected system.

```sh
umask 077
mkdir -p recovery
docker compose cp backup:/backups/db ./recovery/
docker compose cp backup:/backups/files ./recovery/
```

Pair `werft-TIMESTAMP.dump` and `werft-files-TIMESTAMP.tar.gz`. Ignore incomplete `.tmp` files. Also preserve the Compose file, image version, secrets and any external object storage. For a consistent maintenance snapshot, pause writes during backup.

Rehearse recovery in an isolated stack with new volumes and the original keys. Start PostgreSQL alone, restore the dump with `pg_restore` into an empty database, and extract the matching trusted archive into the empty app data volume mounted at `/data`. Restore external storage separately. Start the matching Werft version and verify sign-in, attachments and calendars before switching traffic. Keep the original data until verification succeeds. Avoid `docker compose down -v` on a live installation.
