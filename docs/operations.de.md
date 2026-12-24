# Werft betreiben

[English](operations.md) · [Installation](../README.de.md#lokal-starten) · [Compose](../docker-compose.yml) · [Einstellungen](../.env.example) · [Alle Funktionen](features.de.md) · [Handbuch](index.de.md)

## Erste Installation

Verwende pro Installation einen eigenen Docker-Standalone-Stack. Die öffentliche Compose-Datei lädt das fertige Werft-Image für Linux auf AMD64 oder ARM64 und startet PostgreSQL und den Sicherungsdienst. Du brauchst Docker Compose v2 oder den Portainer-Stack-Editor. Ein GitHub-Konto ist nicht erforderlich.

1. Kopiere die verlinkte Compose-Datei. Lege in Portainer einen Stack an und füge sie in den Web-Editor ein. Alternativ wählst du das öffentliche Git-Repository mit `docker-compose.yml` im Hauptverzeichnis.
2. Trage die folgenden Werte als Stack-Variablen oder in einer privaten `.env` neben der Datei ein. Erzeuge jeden Schlüssel separat. Bewahre eine verschlüsselte Kopie außerhalb des Servers auf.
3. Stelle den Stack bereit. Im Terminal verwendest du `docker compose config --quiet`, danach `docker compose pull` und `docker compose up -d --wait`.
4. Lies den Einrichtungsschlüssel im privaten Protokoll des App-Containers ab. Öffne die konfigurierte Adresse und lege das erste Konto an. Halte Protokolle mit Schlüsseln unter Verschluss.

| Variable | Beispiel oder Befehl zum Erzeugen |
| --- | --- |
| `WERFT_URL` | `https://werft.example.com` |
| `WERFT_SECRET` | `openssl rand -hex 48` |
| `DB_PASSWORD` | `openssl rand -hex 32` |
| `WERFT_PLAN_KEY` | `openssl rand -hex 32` |
| `WERFT_LANGUAGE` | Optional, `en` oder `de` |
| `WERFT_PORT` | Optionaler Host-Port, standardmäßig `8080` |

Trage die erzeugten Werte ein. Behalte vorhandene Schlüssel und Datenbankzugänge bei Updates bei. Wenn deine Installation den Kalenderschlüssel bisher aus dem Hauptschlüssel ableitet, behalte diese Einstellung bei.

## Ports und HTTPS

Die App ist standardmäßig unter `127.0.0.1:8080` erreichbar. Setze `WERFT_PORT=9080` und stelle den Stack neu bereit, um `127.0.0.1:9080` zu verwenden. Im Container bleibt der Port 3000 gleich.

| Zugriff | WERFT_URL | Proxy-Ziel |
| --- | --- | --- |
| Lokaler Browser auf dem Server | `http://localhost:9080` | Keines |
| HTTPS-Proxy auf dem Host | `https://werft.example.com:8443` | `http://127.0.0.1:9080` |
| Proxy im selben Docker-Netzwerk | `https://werft.example.com` | `http://app:3000` |

Richte den öffentlichen Port und das TLS-Zertifikat am Proxy ein. Leite den ursprünglichen Host und das Protokoll weiter. Erlaube WebSocket-Verbindungen für `/api/ws` und `/api/s/<token>/collab`. PostgreSQL bleibt intern. Allein durch Ändern des Host-Ports wird Werft nicht im Netzwerk freigegeben.

## Updates

Erstelle zuerst eine Sicherung. Compose verwendet standardmäßig eine feste Version. Für eine andere Version setzt du `WERFT_IMAGE` auf die vollständige Image-Adresse des Releases. Für die neueste stabile Version verwende `WERFT_IMAGE=ghcr.io/struexio/werft:latest`. Laufende Container übernehmen Updates erst beim erneuten Laden und Bereitstellen.

Aktiviere in Portainer beim Aktualisieren des Stacks das erneute Laden des Images. Im Terminal verwendest du dasselbe Projektverzeichnis und denselben Projektnamen.

```sh
docker compose pull app
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:9080/api/health/ready
```

Ersetze 9080 durch deinen Host-Port. Prüfe die gemeldete Version, melde dich an und öffne einen vorhandenen Anhang.

## Sicherung und Wiederherstellung

Der Sicherungsdienst erstellt beim Start und täglich um 02:30 Uhr Datenbank- und Dateiarchive. Voreingestellt sind die Zeitzone Europe/Berlin und 14 Tage lokale Aufbewahrung. Prüfe `docker compose logs --tail=30 backup`. Kopiere passende Paare auf ein separates, geschütztes System.

```sh
umask 077
mkdir -p recovery
docker compose cp backup:/backups/db ./recovery/
docker compose cp backup:/backups/files ./recovery/
```

Verwende `werft-ZEITSTEMPEL.dump` und `werft-files-ZEITSTEMPEL.tar.gz` mit identischem Zeitstempel. Ignoriere unvollständige `.tmp`-Dateien. Sichere zusätzlich die Compose-Datei, die Image-Version, die Schlüssel und gegebenenfalls den externen Objektspeicher. Pausiere Schreibzugriffe während einer geplanten konsistenten Sicherung.

Teste die Wiederherstellung in einem isolierten Stack mit neuen Volumes und den ursprünglichen Schlüsseln. Starte zuerst nur PostgreSQL, spiele den Dump mit `pg_restore` in eine leere Datenbank ein und entpacke das zugehörige vertrauenswürdige Archiv in das leere Datenvolume der App unter `/data`. Stelle externen Speicher separat wieder her. Starte die passende Werft-Version und prüfe Anmeldung, Anhänge und Kalender, bevor du den Verkehr umleitest. Bewahre die Originaldaten bis zum erfolgreichen Test auf. Vermeide `docker compose down -v` auf produktiven Installationen.
