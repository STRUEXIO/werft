<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/werft-dark.svg">
    <img src="docs/images/werft-light.svg" width="246" alt="">
  </picture>
</p>

<h1 align="center">Werft – Projektmanagement zum Selbsthosten</h1>

<p align="center">
  Plant Aufgaben, schreibt gemeinsam und prüft Entwürfe an einem Ort.<br>Eure Kunden sehen nur, was ihr mit ihnen teilt.
</p>

<p align="center">
  <a href="https://demo.werft-app.de/"><strong>Live-Demo öffnen</strong></a> &nbsp;
  <a href="#lokal-starten">Docker Compose</a> &nbsp;
  <a href="docs/features.de.md">Funktionen</a> &nbsp;
  <a href="docs/index.de.md">Handbuch</a>
</p>

<p align="center">
  <a href="docs/operations.de.md">Betrieb</a> &nbsp;
  <a href="LICENSE">AGPL-3.0-only</a> &nbsp;
  <a href="SECURITY.md">Sicherheit</a> &nbsp;
  <a href="README.md">English</a>
</p>

<p align="center">Auf der Anmeldeseite findet ihr die deutschen und englischen Zugangsdaten. Alle teilen sich die Demo. Sie wird jede Nacht zurückgesetzt. Bitte verwendet nur fiktive Daten.</p>

![Werft-Board zum Website-Relaunch des Hafenmuseums mit offenen Aufgaben, laufenden Arbeiten, Prüfungen und erledigten Aufgaben](.github/screenshots/board.png)

## So arbeitet ihr in Werft

Das Hafenmuseum überarbeitet seine Website. Auf dem Board seht ihr, wer die Texte schreibt, welche Entwürfe auf Freigabe warten und was schon fertig ist. Die Screenshots zeigen Beispieldaten.

### Projektübersicht

Hier seht ihr den Projektfortschritt, offene Entscheidungen und Rückmeldungen zum aktuellen Entwurf der Startseite.

![Projektübersicht mit Fortschritt, angehefteten Aufgaben und offenen Rückmeldungen](.github/screenshots/overview.png)

### Aufgaben und Gastzugang

| Teamansicht | Gastansicht |
| --- | --- |
| [![Aufgabe mit formatiertem Briefing, Priorität und Zuständigkeit](.github/screenshots/task.png)](.github/screenshots/task.png) | [![Gastansicht mit geteilten Aufgaben und einer Bitte um Prüfung](.github/screenshots/guest.png)](.github/screenshots/guest.png) |
| Haltet das Briefing fest, verteilt Zuständigkeiten und verknüpft Aufgaben. | Gebt einen Entwurf zur Prüfung frei. Eure interne Planung bleibt privat. |

<details>
<summary>Zeitachse mit Abhängigkeiten ansehen</summary>

![Zeitachse mit Aufgaben, Meilensteinen und Abhängigkeiten](werft-timeline.webp)

</details>

Werft gibt es auch [im Abo bei STRUEX](https://werft-app.de/preise).

[Werft Agents (Beta ab 0.379.0)](docs/operations.de.md#werft-agents) ist standardmäßig ausgeschaltet. Probiere die Einrichtung mit einer Testaufgabe aus.

## Performance bei 100.000 Aufgaben

Beim Suchen und Öffnen einer Aufgabe sank die Wartezeit im lokalen Test von **1,02 auf 0,46 Sekunden**. Das sind **55 % weniger Wartezeit** mit Werft 0.383.0 gegenüber 0.382.0.

<details>
<summary>Messwerte und Testbedingungen</summary>

| Vorgang (Median) | 0.382.0 | 0.383.0 | Zeitersparnis |
|---|---:|---:|---:|
| Exakten Titel einfügen bis zum sichtbaren Treffer | 550 ms | 205 ms | 63 % |
| Treffer auswählen bis zum sichtbaren Titelfeld | 479 ms | 250 ms | 48 % |
| Beide Wartezeiten zusammen | 1.024 ms | 461 ms | 55 % |
| 200 Aufgaben per API anlegen (separater Test) | 821 ms | 99 ms | 88 % |

Werft startet die Suche, während die Ergebnisansicht lädt, und kann beim Öffnen die bereits geladene Detailansicht wiederverwenden. Bei der Sammelanlage bündelt Werft Datenbankarbeit.

Beide Versionen liefen auf demselben lokalen Linux-Rechner mit synthetischen Daten ohne parallele Last. Pro Version haben wir in Chromium zehnmal per Mausklick und zehnmal per Enter geöffnet. Für den Gesamtwert haben wir die Wartezeiten je Durchgang ohne die Zeit für die Auswahl addiert und daraus den Median gebildet. Die API-Messung umfasst je Version zehn Aufrufe nach einem Warmlauf mit jeweils 200 einfachen Titeln in einem neuen Projekt ohne Erstellungsregeln. Hardware, Netzwerk und Last beeinflussen die Ergebnisse.

</details>

## Lokal starten

Du brauchst Docker Compose ab Version 2, curl und OpenSSL. Compose lädt `ghcr.io/struexio/werft:0.384.0` für Linux auf AMD64 oder ARM64. Du brauchst weder ein GitHub-Konto noch einen lokalen Build.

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

Für Updates zuerst ein Backup erstellen. Trage dann `WERFT_IMAGE=ghcr.io/struexio/werft:VERSION` mit der gewünschten Versionsnummer in deine bestehende `.env` ein und führe `docker compose pull && docker compose up -d` aus. Behalte deine Schlüssel und Volumes.

Für einen eigenen Build aus dem Quellcode kannst du bei Bedarf mit `sh tools/init-env.sh` einmalig eine neue `.env` anlegen. Führe dann `docker build -t werft:local .` und `WERFT_IMAGE=werft:local docker compose up -d` aus.

Der Server verwendet für E-Mails und Nachrichten ohne persönliche Sprachwahl standardmäßig Englisch. Mit `WERFT_LANGUAGE=de` in `.env` stellst du den Server auf Deutsch. Die Oberfläche verwendet die gespeicherte Sprache oder die erste unterstützte Browsersprache und fällt sonst auf Englisch zurück.

Öffne http://localhost:8080 und nutze den Einrichtungsschlüssel aus dem privaten Protokoll für das erste Konto. Das Skript erzeugt eigene Zufallswerte und überschreibt keine vorhandene .env. Bewahre diese Datei vertraulich und gesichert auf.

Vor dem öffentlichen Betrieb WERFT_URL auf die externe HTTPS-Adresse setzen. Der lokale Port ist auf 127.0.0.1 beschränkt. Der Reverse-Proxy muss HTTP und WebSockets weiterleiten. Datenbank, Dateien und Schlüssel getrennt vom Server sichern und die Wiederherstellung testen. Weitere Einstellungen stehen in [.env.example](.env.example).

### Portainer und andere Compose-Stacks

Verwende [docker-compose.yml](docker-compose.yml) für einen Docker-Standalone-Stack. Kopiere die Datei in den Stack-Editor oder wähle das Git-Repository mit dieser Datei im Hauptverzeichnis. Der Stack lädt das fertige Image direkt.

- Setze `WERFT_URL` auf deine externe HTTPS-Adresse. Erzeuge `WERFT_SECRET` mit `openssl rand -hex 48`. Führe für `DB_PASSWORD` und `WERFT_PLAN_KEY` jeweils separat `openssl rand -hex 32` aus. Behalte die Werte bei Updates bei.
- Ohne `WERFT_IMAGE` gilt die Version in der Datei. Für die neueste stabile Version setze `WERFT_IMAGE=ghcr.io/struexio/werft:latest` und lade das Image beim erneuten Bereitstellen neu.
- Der Host-Port ist nur lokal erreichbar. Verwende einen Reverse Proxy auf dem Host mit WebSocket-Unterstützung oder verbinde einen Proxy-Container mit dem Stack-Netzwerk und leite an `app:3000` weiter. Den Einrichtungsschlüssel findest du im privaten Log des App-Containers.

### Host-Port ändern

Setze `WERFT_PORT=9080` in den Stack-Variablen oder in der `.env` und stelle den Stack neu bereit. Damit verweist `127.0.0.1:9080` auf den Container-Port `3000`. Passe bei einem Proxy auf dem Host das Ziel auf `http://127.0.0.1:9080` an. Für `WERFT_URL` gilt die Adresse im Browser, bei abweichendem öffentlichem Port zum Beispiel `https://werft.example.com:8443`. Lokal ohne Proxy verwendest du `WERFT_URL=http://localhost:9080`.

## Mitarbeit und Lizenz

Die [Entwicklungsanleitung](README.md#develop) beschreibt die Tests. Die Testdatenbank wird geleert. Verwende dafür ausschließlich eine eigene Testinstanz. [Sicherheitsmeldungen](SECURITY.md) bitte vertraulich behandeln.

Werft steht unter der [AGPL-3.0-only](LICENSE). Wenn ihr Werft ändert und über ein Netzwerk bereitstellt, bietet den Nutzern gemäß Abschnitt 13 gut sichtbar und kostenfrei den zugehörigen Quellcode eurer Version an. Im Docker-Build führen die Hilfe und die Fußzeile zum Quellcode-Download. Bei eigenen Änderungen die Dateiliste SOURCE.txt prüfen und den Download neu bauen. [Änderungen](CHANGES.md) und [Hinweise zu Drittanbietern](THIRD_PARTY_NOTICES.txt).
