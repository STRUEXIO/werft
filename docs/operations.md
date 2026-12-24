# Running Werft

[Deutsch](operations.de.md) · [Installation](../README.md#run-locally) · [Compose](../docker-compose.yml) · [Settings](../.env.example) · [All features](features.md) · [User manual](index.md)

## First installation

Use one Docker Standalone stack per installation. The public Compose file includes a prebuilt Linux image for AMD64 or ARM64, PostgreSQL, and a backup service. Use Docker Compose v2 or the Portainer stack editor. No source code checkout or registry login is required.

1. Copy the linked Compose file. In Portainer, create a stack and paste it into the web editor. Alternatively, select the public Git repository and use `docker-compose.yml` at its root.
2. Set the variables below as stack variables or save them in a private `.env` file next to the Compose file. Generate each secret individually. Store an encrypted copy separately from the server.
3. Deploy the stack. Use the CLI to run `docker compose config --quiet`, then `docker compose pull`, and finally `docker compose up -d --wait`.
4. Find the initial setup key in the private app logs. Open the configured URL and create the first account. Keep logs containing keys confidential.

| Variable | Example or generation command |
| --- | --- |
| `WERFT_URL` | `https://werft.example.com` |
| `WERFT_SECRET` | `openssl rand -hex 48` |
| `DB_PASSWORD` | `openssl rand -hex 32` |
| `WERFT_PLAN_KEY` | `openssl rand -hex 32` |
| `WERFT_LANGUAGE` | Optional; `en` or `de` |
| `WERFT_PORT` | Optional host port; default is `8080` |

Enter the generated values, not the command text. Retain existing keys and database credentials across redeployments. If a prior installation obtained its calendar key from the main secret, retain that configuration.

## Ports and HTTPS

The default binding is `127.0.0.1:8080`. Set `WERFT_PORT=9080` to use `127.0.0.1:9080` and redeploy. The container continues to listen on port 3000.

| Access | WERFT_URL | Proxy target |
| --- | --- | --- |
| Local browser on the server | `http://localhost:9080` | None |
| HTTPS proxy on the host | `https://werft.example.com:8443` | `http://127.0.0.1:9080` |
| Proxy on the same Docker network | `https://werft.example.com` | `http://app:3000` |

Configure the external listener and TLS certificate at the proxy. Forward the original host and protocol, and allow WebSocket upgrades for `/api/ws` and `/api/s/<token>/collab`. Keep PostgreSQL internal. Changing only the host port does not make Werft accessible on the network.

## Updates

Back up first. The default image is pinned in Compose. To use a different release, set `WERFT_IMAGE` to the full image reference from the release. To use the current stable release, set `WERFT_IMAGE=ghcr.io/struexio/werft:latest`. An existing container retains its current image until you pull and redeploy.

In Portainer, enable image re-pulling when updating the stack. With the CLI, use the same project directory and project name.

```sh
docker compose pull app
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:9080/api/health/ready
```

Replace 9080 with your host port. Verify the reported version, sign in, and open an existing attachment.

## Backups and recovery

The backup service creates PostgreSQL dumps and file archives on startup and daily at 02:30 (default time zone: Europe/Berlin). Local retention is set to 14 days by default. Run `docker compose logs --tail=30 backup` to check logs. Copy a matching pair to a separate protected system.

```sh
umask 077
mkdir -p recovery
docker compose cp backup:/backups/db ./recovery/
docker compose cp backup:/backups/files ./recovery/
```

Pair `werft-TIMESTAMP.dump` and `werft-files-TIMESTAMP.tar.gz`. Skip incomplete `.tmp` files. Also retain the Compose file, image version, secrets, and any external object storage. For a consistent maintenance snapshot, pause writes during backup.

Rehearse recovery in an isolated stack with new volumes and the original keys. Start PostgreSQL alone, restore the dump with `pg_restore` into an empty database, and extract the matching trusted archive into the empty app data volume mounted at `/data`. Restore external storage separately. Start the matching Werft version and verify sign-in, attachments and calendars before switching traffic. Keep the original data until verification succeeds. Avoid `docker compose down -v` on a live installation.
