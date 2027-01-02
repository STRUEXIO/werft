#!/bin/sh
# Werft – Sicherung prüfen oder wiederherstellen (Paket P10). Im Verzeichnis der docker-compose.yml ausführen.
#
#   ./werft-restore.sh liste                 verfügbare Sicherungen anzeigen
#   ./werft-restore.sh pruefen [ZEIT]        Sicherung in eine Prüf-Datenbank einspielen und zählen – ohne Ausfall
#   ./werft-restore.sh zurueck [ZEIT] [--ja] Datenbank UND Dateien auf diesen Stand zurücksetzen (App bleibt gestoppt)
#
# ZEIT ist der Stempel aus dem Dateinamen (z. B. 20261026-023000); ohne Angabe die neueste Sicherung.
# Vor dem Zurücksetzen entsteht automatisch eine Sicherung des aktuellen Stands („vor-wiederherstellung“).
# Andere Compose-Aufrufe (z. B. Portainer-Stack mit eigener Datei):  COMPOSE="docker compose -f stack.yml -p werft"
set -eu

COMPOSE="${COMPOSE:-docker compose}"
cmd="${1:-hilfe}"
stamp="${2:-}"
yes="no"
for a in "$@"; do [ "$a" = "--ja" ] && yes="ja"; done
[ "$stamp" = "--ja" ] && stamp=""

# Im backup-Container sind PGHOST/PGUSER/PGPASSWORD/PGDATABASE gesetzt und /backups eingebunden
inbackup() { $COMPOSE exec -T backup sh -c "$1"; }

latest() { inbackup 'ls -1 /backups/db | sed -n "s/^werft-\([0-9]\{8\}-[0-9]\{6\}\)\.dump$/\1/p" | sort | tail -1'; }

need_stamp() {
  if [ -z "$stamp" ]; then stamp="$(latest)"; fi
  if [ -z "$stamp" ]; then echo "Keine Sicherung gefunden (/backups/db/werft-*.dump)." >&2; exit 1; fi
  if ! inbackup "test -f /backups/db/werft-$stamp.dump"; then echo "Sicherung werft-$stamp.dump fehlt." >&2; exit 1; fi
}

counts() {
  inbackup "psql -X -A -t -d \"$1\" -c \"select 'Workspaces: ' || (select count(*) from workspace) || ' · Projekte: ' || (select count(*) from project) || ' · Aufgaben: ' || (select count(*) from task) || ' · Konten: ' || (select count(*) from \\\"user\\\")\""
}

case "$cmd" in
  liste)
    inbackup 'echo "Datenbank:"; ls -1sh /backups/db; echo; echo "Dateien:"; ls -1sh /backups/files'
    ;;

  pruefen)
    need_stamp
    echo "Prüfe werft-$stamp.dump in einer eigenen Datenbank (der Betrieb läuft weiter) …"
    inbackup "dropdb --if-exists werft_pruefung && createdb werft_pruefung && pg_restore --no-owner --exit-on-error -d werft_pruefung /backups/db/werft-$stamp.dump"
    counts werft_pruefung
    inbackup "test -s /backups/files/werft-files-$stamp.tar.gz && tar -tzf /backups/files/werft-files-$stamp.tar.gz >/dev/null && echo \"Dateien: \$(tar -tzf /backups/files/werft-files-$stamp.tar.gz | grep -vc '/\$') im Archiv lesbar\""
    inbackup "dropdb werft_pruefung"
    echo "Prüfung ok: Sicherung $stamp lässt sich vollständig einspielen."
    ;;

  zurueck)
    access_sql="$(dirname "$0")/restore-access.sql"
    test -r "$access_sql" || { echo "restore-access.sql fehlt." >&2; exit 1; }
    : "${WERFT_RESTORE_OPERATOR:?WERFT_RESTORE_OPERATOR für das Audit angeben}"
    if [ "${WERFT_RESTORE_ACCESS:-}" != current ]; then
      echo "Kein bestätigter Rechtestand. Externen Zugriff gesperrt lassen. Nur mit geprüfter aktueller Datenbank WERFT_RESTORE_ACCESS=current verwenden." >&2
      exit 1
    fi
    need_stamp
    case "$stamp" in *[!0-9-]*) echo "Ungültiger Zeitstempel." >&2; exit 1;; esac
    if [ "$yes" != "ja" ]; then
      printf 'Werft auf den Stand %s zurücksetzen? Alles danach geht verloren (eine Sicherung des jetzigen Stands wird vorher angelegt). [ja/NEIN] ' "$stamp"
      read -r answer
      [ "$answer" = "ja" ] || { echo "Abgebrochen."; exit 1; }
    fi
    now="$(date +%Y%m%d-%H%M%S)"
    echo "1/5 Sicherung des jetzigen Stands: werft-vor-wiederherstellung-$now …"
    inbackup "pg_dump -Fc -f /backups/db/werft-vor-wiederherstellung-$now.dump && tar -czf /backups/files/werft-files-vor-wiederherstellung-$now.tar.gz -C /data ."
    echo "2/5 App anhalten …"
    $COMPOSE stop app
    echo "3/5 Datenbank einspielen (in einer Transaktion – bei Fehler bleibt der alte Stand) …"
    # Keep the current permissions in transaction-local tables until reconciliation succeeds.
    $COMPOSE exec -T -e WERFT_RESTORE_OPERATOR -e "RESTORE_STAMP=$stamp" backup sh -ec '
      umask 077
      tmp=$(mktemp /backups/.restore-XXXXXXXX)
      trap "rm -f -- $tmp" EXIT
      pg_restore --clean --if-exists --no-owner --exit-on-error -f "$tmp" "/backups/db/werft-$RESTORE_STAMP.dump"
      psql -X -1 -v ON_ERROR_STOP=1 -v operator="$WERFT_RESTORE_OPERATOR" -v restore_file="$tmp" -d "$PGDATABASE" -f -
    ' < "$access_sql"
    echo "4/5 Dateien einspielen …"
    # /data ist im backup-Container nur lesbar: ein kurzlebiger Container bindet beide Volumes schreibend ein
    bid="$($COMPOSE ps -q backup)"
    data_vol="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$bid")"
    backup_vol="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/backups"}}{{.Name}}{{end}}{{end}}' "$bid")"
    docker run --rm -v "$data_vol":/data -v "$backup_vol":/backups:ro alpine:3 \
      sh -c "find /data -mindepth 1 -delete && tar -xzf /backups/files/werft-files-$stamp.tar.gz -C /data"
    echo "5/5 Datenbestand prüfen …"
    counts "\$PGDATABASE"
    echo "Stand $stamp eingespielt. App bleibt gestoppt."
    echo "Vor dem Start Anmeldeverfahren, Konten, Gruppenrechte und Freigaben prüfen."
    echo "Bei gesperrtem externem Zugriff mit $COMPOSE start app starten und Zugriffstests durchführen."
    ;;

  *)
    sed -n '2,10p' "$0"
    ;;
esac
