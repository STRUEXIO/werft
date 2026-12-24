# Werft

**Open Source** · [AGPL-3.0-only](LICENSE) · [English](README.md) · [Selbst hosten](#lokal-starten) · [Sicherheit](SECURITY.md)

**Ein Projektraum für dein Team und eure Kunden.** Plane Aufgaben, halte Entscheidungen in gemeinsamen Notizen fest und teile gezielt Dateien mit Gästen. Deine interne Planung bleibt im Team.

**[Demo starten](https://cloud.struex.com/werft/demo?utm_source=github&utm_medium=readme&utm_campaign=werft_de&utm_content=demo)** · [Hosting von STRUEX ab 69 € im Monat](https://werft-app.de/preise?utm_source=github&utm_medium=readme&utm_campaign=werft_de&utm_content=plans) · [Persönliche Demo anfragen](https://werft-app.de/kontakt?utm_source=github&utm_medium=readme&utm_campaign=werft_de&utm_content=contact)

![Projektzeitachse mit Aufgaben, Meilensteinen und Abhängigkeiten in Werft, mit Beispieldaten](werft-timeline.webp)

## Vom ersten Briefing bis zur Freigabe

Stell dir vor, ihr organisiert einen Messeauftritt.

1. Schreib das Briefing mit dem Team und verteile die Aufgaben. Jede Person sieht unter „Mein Tag“, was ansteht.
2. Wechsle von der Liste zur Zeitachse. Verknüpfe Druck und Freigabe, damit ihr seht, was sich bei einer späten Abnahme verschiebt.
3. Teile den Entwurf mit dem Kunden. Er sieht die freigegebenen Inhalte, während euer Budget intern bleibt.
4. Speichere den Ablauf als Vorlage für die nächste Messe.

## Wer betreibt Werft?

Mit **STRUEX** bekommt ihr eine eigene Instanz in Deutschland, tägliche Backups und technischen Support per E-Mail. Alle Tarife enthalten dieselben Funktionen. Gäste und Personen, die über Freigabelinks mitschreiben, zählen nicht zur Mitgliederzahl.

| Tarif | Mitglieder | Dateispeicher | Monatlich inkl. 19 % MwSt. |
| --- | ---: | ---: | ---: |
| Starter | bis 10 | 25 GB | 69 € |
| Team | bis 25 | 50 GB | 129 € |
| Business | bis 60 | 100 GB | 249 € |

Beispiel für eine Agentur mit acht Teammitgliedern und zwölf Kundengästen. Bei bis zu 25 GB reicht Starter für insgesamt **69 € im Monat**. Optionale KI-Nutzung rechnet ihr direkt mit eurem KI-Anbieter ab.

**[Aktuelle Preise ansehen und Hosting buchen](https://werft-app.de/preise?utm_source=github&utm_medium=readme&utm_campaign=werft_de&utm_content=booking)**

Ihr betreibt lieber selbst? Mit Docker Compose laufen Anwendung und PostgreSQL auf eurem Server. Ihr kümmert euch um Updates, Backups und Wiederherstellung.

## Was steckt in diesem Repository?

Ihr bekommt die Werft-Anwendung mit Server, Weboberfläche, gemeinsamen Paketen, Tests und Docker Compose für eine eigene Installation. Ihr braucht dafür weder ein STRUEX-Konto noch ein Abo oder einen Lizenzschlüssel. Buchungen, Zahlungen und die Verwaltung gehosteter Instanzen laufen über die separate, proprietäre STRUEX-Plattform. Sie ist hier nicht enthalten.

## Lokal starten

Du brauchst Docker Compose ab Version 2, curl und OpenSSL. Compose lädt `ghcr.io/struexio/werft:0.376.0` für Linux auf AMD64 oder ARM64. Du brauchst weder ein GitHub-Konto noch einen lokalen Build.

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

## Mitarbeit und Lizenz

Die [Entwicklungsanleitung](README.md#develop) beschreibt die Tests. Die Testdatenbank wird geleert. Verwende dafür ausschließlich eine eigene Testinstanz. [Sicherheitsmeldungen](SECURITY.md) bitte vertraulich behandeln.

Werft steht unter der [AGPL-3.0-only](LICENSE). Wenn ihr Werft ändert und über ein Netzwerk bereitstellt, bietet den Nutzern gemäß Abschnitt 13 gut sichtbar und kostenfrei den zugehörigen Quellcode eurer Version an. Im Docker-Build führen die Hilfe und die Fußzeile zum Quellcode-Download. Bei eigenen Änderungen die Dateiliste SOURCE.txt prüfen und den Download neu bauen. [Änderungen](CHANGES.md) und [Hinweise zu Drittanbietern](THIRD_PARTY_NOTICES.txt).
