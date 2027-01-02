# Werft im Überblick

[English](features.md) · [Betriebshandbuch](operations.de.md) · [ENV-Vorlage](../.env.example) · [Docker Compose](../docker-compose.yml) · [Handbuch](index.de.md)

In der Projektleitung kannst du über **Werkzeuge verwalten** weitere Funktionen einschalten. Was du siehst, hängt auch von deiner Rolle, dem Bereich und den Richtlinien deiner Arbeitsgruppe ab.

**Gescannte PDFs** · Mit `WERFT_PDF_OCR` auf `on` erkennt Werft deutschen und englischen Text auf den ersten drei Seiten gescannter PDFs ohne Textebene. Die Erkennung läuft lokal und ist standardmäßig ausgeschaltet (`off`).

**Konfiguration lesen** · Für die Standardinstallation sind `WERFT_URL`, `WERFT_SECRET` und `DB_PASSWORD` erforderlich. Ein Strich bedeutet, dass es für diese Funktion keine eigene zusätzliche Umgebungsvariable gibt. Bei Integrationen können dennoch Zugangsdaten in der Oberfläche nötig sein. Die dritte Spalte nennt sowohl notwendige Anschlüsse als auch optionale Vorgaben und Grenzwerte. Trage Serverwerte in der privaten `.env` oder in Portainer als Stack-Variablen ein und stelle den Stack neu bereit. Hinweise zu eigenen Serverkonfigurationen gelten außerhalb des unveränderten Compose-Stacks.

**Schnelleinstieg** · Für Mail kannst du alternativ die Instanzverwaltung nutzen. Richte KI, Jira, Firmenanmeldung und externe Laufwerke direkt in Werft ein. Der KI-Assistent benötigt einen eigenen Anbieter. Prüfe vorab, welche Inhalte an den Anbieter gehen dürfen.

[Werft Agents](operations.de.md#werft-agents) ist ab 0.379.0 optional verfügbar. `WERFT_AGENTS` aktiviert die Funktion. `WERFT_AGENT_DAILY_LIMIT` begrenzt direkte API-Starts pro Projekt und UTC-Tag (Standard 20, 0 sperrt sie). `WERFT_AGENT_LOCAL_URL` und `WERFT_AGENT_LOCAL_MODELS` legen den vertrauenswürdigen lokalen Endpunkt und die erlaubten Modelle fest.

## Inhalt

1. [Einstieg und persönliche Oberfläche](#section-1)
2. [Arbeitsgruppen und Projekte](#section-2)
3. [Aufgaben und Ansichten](#section-3)
4. [Mein Tag, Kalender und Benachrichtigungen](#section-4)
5. [Dateien und Medien](#section-5)
6. [Notizen, Wiki und Journal](#section-6)
7. [Kommunikation, Freigaben und Entscheidungen](#section-7)
8. [Anfragen, Formulare und Mail](#section-8)
9. [Veranstaltungen und Kontakte](#section-9)
10. [Steuerung, Zeit und Finanzen](#section-10)
11. [Regeln und Vorlagen für Abläufe](#section-11)
12. [Zugriff und externe Zusammenarbeit](#section-12)
13. [Integrationen und Schnittstellen](#section-13)
14. [KI-Assistent und Werkzeuge](#section-14)
15. [Administration und Datenschutz](#section-15)
16. [Installation und Betrieb](#section-16)

<a id="section-1"></a>

## Einstieg und persönliche Oberfläche

<details><summary>Bildschirmfoto · Ersteinrichtung</summary>

![Ersteinrichtung](images/de-setup.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Ersteinrichtung](handbook/26.md#how-1)** | Erstes Konto und erste Arbeitsgruppe anlegen. Ohne festen Schlüssel steht der zufällige Schlüssel im privaten App-Log. | `WERFT_SETUP_KEY` `WERFT_ADMIN_EMAIL` |
| **[Instanzname](handbook/23.md#how-2)** | Die Installation für Mitglieder benennen. | `WERFT_INSTANCE_NAME` |
| **[Sprache](handbook/02.md#how-3)** | Deutsch oder Englisch wählen. Die Serversprache greift bei fehlender persönlicher Wahl und in E-Mails. | `WERFT_LANGUAGE` |
| **[Anmeldung](handbook/02.md#how-4)** | E-Mail und Passwort nutzen, eine Einladung annehmen oder den Kontozugang wiederherstellen. | — |
| **[Anmeldelink](handbook/02.md#how-4)** | Per E-Mail einen Zugang ohne Passworteingabe anfordern. Mailversand vorausgesetzt. | `SMTP_HOST` |
| **[Erneute Bestätigung](handbook/02.md#how-4)** | Sensible Kontoänderungen mit Passwort oder frischem Anmeldelink bestätigen. | — |
| **[Passkeys](handbook/02.md#how-7)** | Passkeys für die Anmeldung mit einem Gerät registrieren und entfernen. | — |
| **[Firmenkonto](handbook/02.md#how-7)** | Ein persönliches Konto mit einem eingerichteten Anmeldeanbieter verbinden. | — |
| **[Profil](handbook/02.md#how-3)** | Anzeigenamen, Profilbild und Kontodaten bearbeiten. | — |
| **[Darstellung](handbook/02.md#how-3)** | Oberfläche und Anzeige der Aufgabendetails persönlich anpassen. | — |
| **[Installation als App](handbook/02.md#how-3)** | Werft auf dem Startbildschirm oder Desktop ablegen und mobil verwenden. | — |
| **[Lobby](handbook/03.md#how-12)** | Projekte als Karten organisieren und über Ordner wiederfinden. | — |
| **[Lobby-Widgets](handbook/03.md#how-13)** | Persönliche Übersichten zusammenstellen und Darstellung, Inhalt und Hintergrund anpassen. | — |
| **[Persönliche Karten](handbook/03.md#how-13)** | Notizzettel, Uhrzeit und den eingerichteten Assistenten als Widgets nutzen. | — |
| **[Projektlage](handbook/03.md#how-13)** | Neuigkeiten, wartende Anfragen, Aufgaben und Termine projektübergreifend anzeigen. | — |
| **[Schnelleingabe und Ablage](handbook/03.md#how-13)** | Direkt aus der Lobby Arbeit erfassen und Material ablegen. | — |
| **[Projektzeitachse](handbook/03.md#how-12)** | Laufzeiten mehrerer Projekte nebeneinander betrachten. | — |
| **[Projektwechsler](handbook/09.md#how-18)** | Zwischen Projekten wechseln und kürzlich verwendete Inhalte wiederfinden. | — |
| **[Befehlspalette](handbook/09.md#how-18)** | Aktionen und Ziele über die Tastatur suchen und starten. | — |
| **[Tastaturkürzel](handbook/27.md#how-20)** | Tastenhilfe öffnen und häufige Aktionen ohne Maus ausführen. | — |
| **[Offline-Status](handbook/24.md#how-21)** | Den letzten geladenen Stand sehen und wartende Änderungen nach Wiederverbindung synchronisieren. | — |
| **[Speicherstatus](handbook/24.md#how-21)** | Noch ausstehende Änderungen und Konflikte bei paralleler Bearbeitung erkennen. | — |
| **[Suche](handbook/09.md#how-18)** | Inhalte und Aktivitäten mit Filtern und Fundort aufrufen. | — |
| **[Hinweise und Hilfe](handbook/10.md#how-24)** | Passende nächste Schritte einblenden, Hinweise abschalten und die Hilfe öffnen. | — |

<a id="section-2"></a>

## Arbeitsgruppen und Projekte

<details><summary>Bildschirmfoto · Projektstatistik</summary>

![Projektstatistik](images/de-overview.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Arbeitsgruppen](handbook/23.md#how-25)** | Getrennte Projektbestände erstellen, konfigurieren und bei Bedarf auflösen. | — |
| **[Lebenszyklus](handbook/23.md#how-25)** | Arbeitsgruppen verwalten und vor der Löschung betroffene Inhalte prüfen. | — |
| **[Teams](handbook/23.md#how-25)** | Mitglieder gruppieren und Zugriffe über Teams organisieren. | — |
| **[Teamübernahme](handbook/23.md#how-25)** | Ein Team als Auswahl für mehrere Projektmitgliedschaften nutzen. | — |
| **[Teamarchiv](handbook/23.md#how-25)** | Nicht mehr verwendete Teams archivieren und in der Verwaltung wiederfinden. | — |
| **[Einladungen](handbook/23.md#how-25)** | Links kopieren oder per E-Mail verschicken und ausstehende Einladungen verwalten. | — |
| **[Projektanlage](handbook/03.md#how-12)** | Leer oder mit einem Projektplan beginnen und Zeitraum sowie Gestaltung wählen. | — |
| **[Projektstatistik](handbook/08.md#how-32)** | Fortschritt, offene Arbeit und überfällige Aufgaben in Kennzahlen vergleichen. | — |
| **[Zweck und Phase](handbook/04.md#how-33)** | Projektziel im Kopf anzeigen und zwischen geplant, laufend und abgeschlossen unterscheiden. | — |
| **[Datenhinweis](handbook/04.md#how-33)** | Am Projektkopf darauf hinweisen, welche Daten nicht erfasst werden sollen. | — |
| **[Vorlagenkatalog](handbook/22.md#how-35)** | Pläne nach Branche oder Einsatzgebiet auswählen und vorab ansehen. | — |
| **[Projektplan](handbook/22.md#how-35)** | Bausteine, Rollen und zeitliche Bezugspunkte einer Vorlage anpassen. | — |
| **[Eigene Vorlagen](handbook/22.md#how-35)** | Wiederverwendbare Bausteine und eigene Projektvorlagen speichern. | — |
| **[Vorlagenprüfung](handbook/22.md#how-35)** | Vor dem Teilen einer Vorlage auf auffällige Inhalte prüfen. | — |
| **[Vorlagenfassungen](handbook/22.md#how-35)** | Eine Vorlage für die Arbeitsgruppe veröffentlichen und Änderungen zunächst als Entwurf behalten. | — |
| **[Duplizieren](handbook/22.md#how-35)** | Ein Projekt als Ausgangspunkt für ein weiteres verwenden. | — |
| **[Projektübertragung](handbook/23.md#how-25)** | Ein Projekt in eine andere Arbeitsgruppe verschieben. | — |
| **[Gestaltung](handbook/04.md#how-33)** | Titelbild, Farben, Symbole und Projektkopf anpassen. | — |
| **[Werkzeuge](handbook/04.md#how-33)** | Benötigte Projektmodule zuschalten und die Werkzeugleiste anpassen. | — |
| **[Übersicht](handbook/08.md#how-32)** | Kennzahlen, angeheftete Inhalte, offene Rückmeldungen und Werkzeugkarten anordnen. | — |
| **[Projektstatus](handbook/08.md#how-32)** | Fortschritt und Handlungsbedarf mit einer kurzen Begründung festhalten. | — |
| **[Signale](handbook/08.md#how-32)** | Blockierte Arbeit und ausstehende Entscheidungen erkennen. | — |
| **[Bereiche](handbook/20.md#how-47)** | Projektinhalte in Bereiche und Unterbereiche gliedern und sortieren. | — |
| **[Bereichskoordination](handbook/20.md#how-47)** | Verantwortung für Team und Unterbereiche gezielt delegieren. | — |
| **[Sichtbarkeit](handbook/20.md#how-47)** | Teamzugriff begrenzen und persönliche Inhalte im privaten Bereich halten. | — |
| **[Bereichswechsel](handbook/20.md#how-47)** | Aufgaben, Dateien, Seiten, Themen, Kontakte und Vorgänge verschieben und Zugriffsänderungen prüfen. | — |
| **[Archiv](handbook/22.md#how-51)** | Abgeschlossene Projekte aus der aktiven Ansicht nehmen und wieder öffnen. | — |
| **[Papierkorb](handbook/22.md#how-51)** | Gelöschte Projekte und Inhalte prüfen, wiederherstellen oder endgültig entfernen. | — |

<a id="section-3"></a>

## Aufgaben und Ansichten

<details><summary>Bildschirmfoto · Schnellerfassung</summary>

![Schnellerfassung](images/de-list.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Schnellerfassung](handbook/05.md#how-53)** | Aufgaben direkt in Listen anlegen, aus Text einfügen oder aus Dateien erstellen. | — |
| **[Listen und Abschnitte](handbook/05.md#how-53)** | Aufgaben gliedern, sortieren und per Ziehen neu anordnen. | — |
| **[Listendesign](handbook/05.md#how-53)** | Farben, Symbole und sichtbare Informationen je Liste wählen. | — |
| **[Zuordnung](handbook/05.md#how-56)** | Verantwortliche, Beteiligte und Kontakte ohne Werft-Konto festhalten. | — |
| **[Labels und Priorität](handbook/05.md#how-56)** | Arbeit kennzeichnen und nach Dringlichkeit ordnen. | — |
| **[Aufgabenschlüssel](handbook/05.md#how-56)** | Aufgaben über Projektkürzel und Nummer finden und direkte Links kopieren. | — |
| **[Eigene Felder](handbook/06.md#how-59)** | Zusätzliche strukturierte Angaben erfassen und in Ansichten nutzen. | — |
| **[Beschreibung](handbook/06.md#how-59)** | Formatierten Text, Links und eingebettete Inhalte gemeinsam bearbeiten. | — |
| **[Codeblöcke](handbook/06.md#how-59)** | Code formatiert einfügen und als Block kopieren. | — |
| **[Aufgabengestaltung](handbook/06.md#how-59)** | Aufgaben mit Bild, Symbol und Farbe visuell unterscheiden. | — |
| **[Detailansicht](handbook/06.md#how-59)** | Aufgaben angedockt oder im Vollbild öffnen und zwischen Details wechseln. | — |
| **[Checklisten](handbook/06.md#how-64)** | Einzelne Schritte abhaken und verbleibende Punkte verfolgen. | — |
| **[Unteraufgaben](handbook/06.md#how-64)** | Größere Aufgaben in einzeln bearbeitbare Aufgaben zerlegen. | — |
| **[Planung](handbook/06.md#how-66)** | Start, Fälligkeit, Dauer und Meilensteine festlegen. | — |
| **[Terminbindung](handbook/06.md#how-66)** | Fristen relativ zu einem Termin verschieben oder die Bindung lösen. | — |
| **[Wiederholungen](handbook/06.md#how-66)** | Regeln für wiederkehrende Aufgaben und deren nächste Termine festlegen. | — |
| **[Abhängigkeiten](handbook/06.md#how-69)** | Vorgänger und Nachfolger verknüpfen und blockierte Aufgaben erkennen. | — |
| **[Terminvorschau](handbook/06.md#how-69)** | Folgen einer neuen Frist für nachfolgende Aufgaben prüfen, gemeinsam verschieben und rückgängig machen. | — |
| **[Terminkonflikte](handbook/06.md#how-69)** | Aufgaben auflisten, die vor dem Ende ihres Vorgängers beginnen. | — |
| **[Zusammenhänge](handbook/06.md#how-69)** | Verwandte Aufgaben und andere Projektinhalte direkt verknüpfen. | — |
| **[Zitate](handbook/06.md#how-71)** | Aussagen mit Kontext und Herkunft in der Aufgabe sichern. | — |
| **[Statusregeln](handbook/07.md#how-72)** | Pro Liste eigene Abläufe und Voraussetzungen für Spaltenwechsel festlegen. | — |
| **[Abschluss](handbook/06.md#how-64)** | Arbeit erledigen, erneut öffnen und den nächsten Schritt wählen oder zurückstellen. | — |
| **[Mehrfachauswahl](handbook/05.md#how-74)** | Mehrere Aufgaben gemeinsam ändern oder verschieben. | — |
| **[Aufgaben aus Anhängen](handbook/05.md#how-75)** | Eine oder mehrere Dateien per Ziehen übernehmen und daraus Arbeit anlegen. | — |
| **[Projektwechsel](handbook/05.md#how-74)** | Aufgaben in ein anderes Projekt übertragen. | — |
| **[Rückgängig](handbook/05.md#how-74)** | Unterstützte Bearbeitungsschritte zurücknehmen. | — |
| **[Kommentare](handbook/06.md#how-71)** | Rückfragen, Antworten und Erwähnungen an der Aufgabe sammeln. | — |
| **[Kommentar als Aufgabe](handbook/06.md#how-71)** | Aus einer Rückmeldung eine verknüpfte Aufgabe erstellen. | — |
| **[Verlauf](handbook/06.md#how-71)** | Änderungen und Arbeitsstand im Aufgabenprotokoll nachvollziehen. | — |
| **[Aktivitätsverlauf](handbook/06.md#how-71)** | Frühere Projektaktivitäten nachladen und zum betroffenen Inhalt zurückkehren. | — |
| **[Folgen](handbook/06.md#how-71)** | Änderungen an ausgewählten Aufgaben abonnieren. | — |
| **[Liste](handbook/05.md#how-53)** | Offene und erledigte Arbeit zeilenweise bearbeiten. | — |
| **[Board](handbook/07.md#how-72)** | Karten zwischen Spalten bewegen und Status sichtbar machen. | — |
| **[Spaltenlimits](handbook/07.md#how-72)** | Eine Höchstzahl gleichzeitiger Karten festlegen und Überschreitungen im Board oder beim Import erkennen. | — |
| **[Tabelle](handbook/07.md#how-86)** | Eigenschaften über Spalten vergleichen und direkt bearbeiten. | — |
| **[Kalender](handbook/07.md#how-86)** | Aufgaben nach Datum überblicken und zeitlich einordnen. | — |
| **[Zeitachse](handbook/07.md#how-86)** | Zeiträume, Meilensteine und Abhängigkeiten grafisch planen. | — |
| **[Gespeicherte Ansichten](handbook/07.md#how-86)** | Filter und Sortierungen wiederverwenden. | — |
| **[Import](handbook/05.md#how-75)** | CSV, Excel, Planner-Exporte und eingefügte Tabellen vor der Übernahme zuordnen. | — |
| **[Export](handbook/07.md#how-86)** | Unterstützte Ansichten als Excel oder CSV ausgeben oder über den Druckdialog als PDF sichern. | — |

<a id="section-4"></a>

## Mein Tag, Kalender und Benachrichtigungen

<details><summary>Bildschirmfoto · Mein Tag</summary>

![Mein Tag](images/de-today.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Mein Tag](handbook/09.md#how-92)** | Aufgaben aus mehreren Projekten sammeln und direkt bearbeiten. | — |
| **[Tagesansicht anpassen](handbook/09.md#how-92)** | Fokus, Agenda, wartende und erledigte Arbeit als Blöcke einblenden und nach Projekt filtern. | — |
| **[Tagesplanung](handbook/09.md#how-92)** | Aufgaben in Zeitblöcke einplanen und Puffer vor und nach Terminen berücksichtigen. | — |
| **[OAuth-Rückleitung](handbook/09.md#how-95)** | Bei Google und Microsoft die öffentliche Werft-Adresse mit dem Pfad `/api/me/planning/oauth/callback` registrieren. | `WERFT_URL` |
| **[Kalenderquellen](handbook/09.md#how-95)** | Mehrere Kalender einblenden und je Quelle festlegen, ob Termine Zeit blockieren. | — |
| **[Kalenderschlüssel](handbook/09.md#how-95)** | Verbindungsdaten schützen. Ohne eigenen Schlüssel wird der Schlüssel aus WERFT_SECRET abgeleitet. Bestehende Werte beibehalten. | `WERFT_PLAN_KEY` |
| **[Google Calendar](handbook/09.md#how-95)** | In der Tagesplanung verbinden. OAuth-Zugang je Verbindung oder als Instanzvorgabe hinterlegen. | `WERFT_PLAN_GOOGLE_CLIENT_ID` `WERFT_PLAN_GOOGLE_CLIENT_SECRET` |
| **[Microsoft und Outlook](handbook/09.md#how-95)** | Kalender in der persönlichen Planung verbinden. OAuth-Daten je Verbindung oder zentral einrichten. | `WERFT_PLAN_MICROSOFT_CLIENT_ID` `WERFT_PLAN_MICROSOFT_CLIENT_SECRET` |
| **[ICS und CalDAV einlesen](handbook/09.md#how-95)** | Externe Kalender über eine Adresse anbinden. Nur vertrauenswürdige interne HTTPS-Hosts bei Bedarf zusätzlich zulassen. | `WERFT_PLAN_ALLOW_HOSTS` |
| **[Projektkalender abonnieren](handbook/09.md#how-101)** | Persönliche ICS-Adresse für sichtbare Fristen, Termine und Meilensteine erzeugen. Das Abo ist nur lesbar. | — |
| **[Aufgaben per CalDAV](handbook/09.md#how-101)** | Zugang für Aufgaben-Apps erstellen, Projektlisten und Mein Tag auswählen, Lese- oder Schreibumfang festlegen und Zugang widerrufen. | — |
| **[Geräteprofil](handbook/09.md#how-101)** | CalDAV-Profil zur Einrichtung auf Apple-Geräten herunterladen. | — |
| **[Posteingang](handbook/10.md#how-24)** | Benachrichtigungen sammeln, prüfen und zum Ursprung springen. | — |
| **[Antwort per Mail](handbook/10.md#how-105)** | Auf Benachrichtigungen per E-Mail reagieren. Plus-Adressierung und Mailabruf konfigurieren. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Erinnerungen](handbook/10.md#how-24)** | An anstehende Arbeit erinnern lassen und Hinweise zurückstellen. | — |
| **[Benachrichtigungsregeln](handbook/10.md#how-24)** | Persönliche Kanäle und zentrale Vorgaben für Ereignisse wählen. | — |
| **[Push](handbook/10.md#how-24)** | Benachrichtigungen auf unterstützten Geräten nach Browserfreigabe empfangen. HTTPS und ausgehende Verbindung erforderlich. | — |
| **[Sofortmail und Zusammenfassung](handbook/10.md#how-105)** | Einzelmeldungen oder gebündelte Berichte wählen. Erfordert den unten beschriebenen Mailversand. | `SMTP_HOST` |
| **[Versandrhythmus](handbook/10.md#how-105)** | Die Zusammenfassung täglich oder wöchentlich am Montag senden lassen. | `SMTP_HOST` |

<a id="section-5"></a>

## Dateien und Medien

<details><summary>Bildschirmfoto · Ablage</summary>

![Ablage](images/de-files.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Ablage](handbook/11.md#how-111)** | Dateien hochladen, in Ordnern organisieren und in Raster oder Liste ansehen. | `WERFT_MAX_UPLOAD_MB` |
| **[Organisation](handbook/11.md#how-111)** | Dateien markieren, sortieren, verschieben, mit Tags versehen und stapelweise bearbeiten. | — |
| **[Dateiansichten](handbook/11.md#how-111)** | Eigene oder gemeinsame Ansichten der Ablage speichern. | — |
| **[Text und Markdown](handbook/11.md#how-114)** | Textdateien erstellen, bearbeiten und Markdown als Vorschau lesen. | — |
| **[Weblinks](handbook/11.md#how-114)** | Externe Seiten als verlinktes Material in der Ablage ablegen. | — |
| **[Linkverlauf](handbook/11.md#how-114)** | Geänderte Zieladressen als neue Fassung speichern und vorherige Adressen nachvollziehen. | — |
| **[Linkabruf](handbook/11.md#how-114)** | In der Administration erlauben, dass Werft Titel abruft und Erreichbarkeit prüft. | — |
| **[Dateiversionen](handbook/11.md#how-118)** | Neue Fassungen hochladen und Rückmeldungen der jeweiligen Fassung zuordnen. | — |
| **[Dateikommentare](handbook/11.md#how-118)** | Anmerkungen an eine Dateifassung hängen und Antworten verfolgen. | — |
| **[Medienvorschau](handbook/11.md#how-118)** | Bilder, PDF, Audio und Video in der Dateiübersicht prüfen. | — |
| **[Markierungen](handbook/11.md#how-118)** | Stellen in Plänen und Medien markieren, kommentieren und als Aufgabe mit Vorschau verfolgen. | — |
| **[Office-Vorschau](handbook/11.md#how-118)** | Office-Dateien für die Ansicht konvertieren. Größe, Seitenzahl und Laufzeit begrenzen. | `WERFT_OFFICE_PREVIEW` `WERFT_OFFICE_BIN` `WERFT_PREVIEW_MAX_MB` `WERFT_PREVIEW_MAX_PAGES` `WERFT_PREVIEW_TIMEOUT_S` |
| **[Protokolle vor Ort](handbook/11.md#how-123)** | Prüfpunkte aus Vorlagen bewerten, Fotos und Notizen ergänzen und Beteiligte am Gerät unterschreiben lassen. | — |
| **[Abschlussprotokoll](handbook/11.md#how-123)** | Das Protokoll abschließen und als PDF im gewählten Ordner ablegen. Danach ist es nicht mehr bearbeitbar. | — |
| **[Mängelverfolgung](handbook/11.md#how-123)** | Beanstandete Punkte mit ihren Fotos in einzelne Aufgaben übernehmen. | — |
| **[Lokale Dateiablage](handbook/26.md#how-126)** | Hochgeladene Dateien im persistenten App-Volume speichern und gelöschte Anhänge befristet wiederherstellen. | `WERFT_TRASH_DAYS` |
| **[S3-Speicher](handbook/26.md#how-126)** | Vorhandenen Bucket für Uploads verwenden. Bucket und Zugangsdaten einrichten, Endpunkt und Region beim Anbieter prüfen. | `WERFT_S3_BUCKET` `WERFT_S3_ACCESS_KEY` `WERFT_S3_SECRET_KEY` `WERFT_S3_ENDPOINT` `WERFT_S3_REGION` `WERFT_S3_PREFIX` `WERFT_S3_PATH_STYLE` |
| **[Speicherverwaltung](handbook/26.md#how-126)** | Lokales Volume oder S3 in der Verwaltung wählen. Ein per Umgebung gesetzter Bucket legt das Backend fest. | `WERFT_S3_BUCKET` |
| **[Externe Laufwerke](handbook/26.md#how-129)** | OneDrive, SharePoint, OpenCloud, Nextcloud oder WebDAV in der Verwaltung für Arbeitsgruppen zulassen. | — |
| **[Dateien verknüpfen oder kopieren](handbook/26.md#how-129)** | Persönliches Laufwerk verbinden und nach den Vorgaben des Dienstes Dateien auswählen. | — |

<a id="section-6"></a>

## Notizen, Wiki und Journal

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Seitenbaum](handbook/12.md#how-131)** | Seiten und Unterseiten anlegen, per Ziehen sortieren und verschieben. | — |
| **[Metadaten](handbook/12.md#how-131)** | Notizen über Datum, Tags, Vorlagen und Filter organisieren. | — |
| **[Gemeinsamer Editor](handbook/12.md#how-133)** | Seiten gemeinsam bearbeiten, Text formatieren und Überschriften für die Gliederung setzen. | — |
| **[Hervorhebungen](handbook/12.md#how-133)** | Hinweisboxen, Textfarben und Markierungen einsetzen. | — |
| **[Einbettungen](handbook/12.md#how-133)** | Medien, Projektmaterial und Verweise auf andere Seiten einfügen. | — |
| **[Sitzungsprotokoll](handbook/12.md#how-133)** | Unterlagen neben der Notiz öffnen und Ergebnisse festhalten. | — |
| **[Seitenkommentare](handbook/12.md#how-133)** | Feedback direkt im Zusammenhang mit der Notiz bearbeiten. | — |
| **[Versionen](handbook/12.md#how-133)** | Bearbeitungsstände prüfen und frühere Fassungen wiederherstellen. | — |
| **[Wissenspflege](handbook/12.md#how-131)** | Verknüpfungen und Seitenstruktur eines Wikis prüfen. | — |
| **[Wiki-Startseite](handbook/12.md#how-131)** | Eine Einstiegsseite auswählen und den Seitenbaum durchsuchen. | — |
| **[Seitenprüfung](handbook/12.md#how-131)** | Eine zuständige Person für die regelmäßige inhaltliche Prüfung einer Seite benennen. | — |
| **[Rückverweise](handbook/12.md#how-131)** | Verlinkende Seiten und direkte Verweise auf Abschnitte einer Seite finden. | — |
| **[Wiki-Transfer](handbook/12.md#how-143)** | Seitenpakete exportieren und Importe aus ZIP, Markdown, Text, HTML oder DOCX vorab prüfen. | — |
| **[Projektjournal](handbook/08.md#how-144)** | Rückmeldungen und Ereignisse chronologisch mit verknüpften Projektinhalten dokumentieren. | — |
| **[Journal teilen](handbook/08.md#how-144)** | Einträge kommentieren, als fortlaufendes Protokoll exportieren und per Link freigeben. | — |

<a id="section-7"></a>

## Kommunikation, Freigaben und Entscheidungen

<details><summary>Bildschirmfoto · Themen</summary>

![Themen](images/de-topics.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Themen](handbook/13.md#how-146)** | Gespräche nach Sachverhalt ordnen und geklärte Punkte in Arbeit überführen. | — |
| **[Projektchat](handbook/13.md#how-146)** | Im Projekt kurze Nachrichten austauschen und Beteiligte ansprechen. | — |
| **[Direktnachrichten und Gruppen](handbook/13.md#how-146)** | Einzelgespräche und Gruppenunterhaltungen außerhalb eines Themas führen. | — |
| **[Präsenz](handbook/13.md#how-146)** | Status, Lesebestätigungen und Schreibaktivität sehen. | — |
| **[Chat in Arbeit umwandeln](handbook/13.md#how-146)** | Inhalte aus Nachrichten als verbindliche Arbeit festhalten. | — |
| **[Abnahme](handbook/14.md#how-151)** | Aufgaben, Notizen oder konkrete Dateifassungen mit Nachricht und optionaler Frist zur Prüfung senden. | — |
| **[Mehrstufige Freigabe](handbook/14.md#how-151)** | Pro Stufe eine oder alle Zustimmungen verlangen. Änderungen stoppen das laufende Verfahren. | — |
| **[Freigaberegister](handbook/14.md#how-151)** | Offene und erledigte Prüfungen samt Ergebnis und geprüfter Fassung nachverfolgen. | — |
| **[Entscheidungen](handbook/14.md#how-151)** | Eine Entscheidung anfordern und das Ergebnis im Projekt festhalten. | — |
| **[Abstimmungen](handbook/16.md#how-155)** | Optionen sammeln, Stimmen abgeben, Abstimmungen schließen oder wieder öffnen. | — |
| **[Terminfindung](handbook/16.md#how-155)** | Terminvorschläge intern oder über einen externen Abstimmungslink vergleichen. | — |

<a id="section-8"></a>

## Anfragen, Formulare und Mail

<details><summary>Bildschirmfoto · Vorgänge</summary>

![Vorgänge](images/de-inbox.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Vorgänge](handbook/15.md#how-157)** | Anfragen prüfen, Zuständigkeit festlegen, Status ändern oder Spam abweisen. | — |
| **[Vorgang als Aufgabe](handbook/15.md#how-157)** | Verknüpfte Arbeit mit Herkunft anlegen und vorhandene Folgeaufgaben wiederfinden. | — |
| **[Formularentwurf](handbook/15.md#how-159)** | Felder und Fragen zusammenstellen, Vorschau prüfen und das Formular öffnen oder pausieren. | — |
| **[Formularvorlagen](handbook/15.md#how-159)** | Mit Vorlagen für Workshop, Helfer, Briefing oder Service beginnen. | — |
| **[Feldtypen](handbook/15.md#how-159)** | Text, E-Mail, Telefon, Datum, Zahlen, Auswahl, Dateien, Bestätigungen und Einwilligungen abfragen. | — |
| **[Bedingte Felder](handbook/15.md#how-159)** | Abschnitte, Pflichtfelder, Folgefragen und Grenzen für Zahlen konfigurieren. | — |
| **[Mailbestätigung](handbook/15.md#how-163)** | Einreichungen erst nach Klick auf den Bestätigungslink annehmen. Pflichtfeld für E-Mail und Versand einrichten. | `SMTP_HOST` |
| **[Spamschutz](handbook/15.md#how-163)** | Optional eine lokale Rechenaufgabe im Browser vor dem Absenden lösen lassen. | — |
| **[Feldzuordnung](handbook/15.md#how-159)** | Antworten in Fälligkeit, Priorität, Labels oder eigene Aufgabenfelder übernehmen. | — |
| **[Antwortexport](handbook/15.md#how-159)** | Formulareingänge als Excel-Datei herunterladen. | — |
| **[Öffentliche Einreichung](handbook/15.md#how-159)** | Ohne Projektkonto mobil einreichen und eine Quittungsnummer erhalten. Doppelte Übermittlungen werden erkannt. | — |
| **[Statusabfrage](handbook/15.md#how-157)** | Den freigegebenen Bearbeitungsstand über die öffentliche Statusseite prüfen. | — |
| **[Anmeldung aus Anfrage](handbook/15.md#how-157)** | Formulardaten in Kontakte und Veranstaltungsanmeldungen übernehmen. | — |
| **[Mailversand](handbook/15.md#how-170)** | SMTP für Einladungen, Anmeldelinks, Benachrichtigungen und Antworten einrichten. Ohne Host bleibt der Versand aus. | `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` |
| **[Mailverwaltung](handbook/15.md#how-170)** | SMTP und IMAP direkt in der Verwaltung einrichten und testen. Gespeicherte Einstellungen ersetzen die jeweiligen Umgebungswerte. | — |
| **[Projektpostfach](handbook/15.md#how-172)** | IMAP-Host und Basisadresse gemeinsam angeben. Ein Postfach mit Plus-Adressierung ordnet Nachrichten den Projekten zu. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` `IMAP_PORT` `IMAP_SECURE` `IMAP_USER` `IMAP_PASSWORD` `IMAP_MAILBOX` `IMAP_POLL_SECONDS` |
| **[Postfachabruf](handbook/15.md#how-172)** | Das eingerichtete Postfach manuell abrufen oder das Abfrageintervall festlegen. | `IMAP_POLL_SECONDS` |
| **[Mailverlauf](handbook/15.md#how-172)** | Aus dem Vorgang antworten und Rückantworten im selben Verlauf sammeln. Versand und Empfang müssen eingerichtet sein. | `SMTP_HOST` `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Quarantäne](handbook/15.md#how-172)** | Nicht zuordenbare Nachrichten prüfen oder verwerfen und Aufbewahrung begrenzen. | `WERFT_QUARANTINE_DAYS` |

<a id="section-9"></a>

## Veranstaltungen und Kontakte

<details><summary>Bildschirmfoto · Projektort</summary>

![Projektort](images/de-events.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Kontakte](handbook/16.md#how-176)** | Personen ohne Konto mit Bild, Organisation, Funktion und Kontaktwegen erfassen. Gleiche E-Mail-Adressen erkennen. | — |
| **[Beteiligte](handbook/16.md#how-176)** | Personen mit Aufgaben und Terminen verknüpfen und ihre Beteiligung nachschlagen. | — |
| **[Offene Rollen](handbook/16.md#how-176)** | Noch unbesetzte Rollen zuordnen und Beiträge je Aufgabe, Termin oder Schicht beschreiben. Das erteilt keine Zugriffsrechte. | — |
| **[Kontaktsichtbarkeit](handbook/16.md#how-176)** | Zugriff auf personenbezogene Angaben und Anmeldungen im Projekt einschränken. | — |
| **[Projektort](handbook/16.md#how-180)** | Standortdaten pflegen und in Terminen wiederverwenden. | — |
| **[Termine](handbook/16.md#how-180)** | Veranstaltungen mit Uhrzeit, Ort und Programmpunkten planen oder absagen. | — |
| **[Online und hybrid](handbook/16.md#how-180)** | Einwahllink und physischen Ort kombinieren und direkt beitreten. | — |
| **[Ablaufplan](handbook/16.md#how-180)** | Programmpunkte aus Terminen übernehmen und eine minutengenaue Regie mit Hinweisen erstellen. | — |
| **[Gästeliste](handbook/16.md#how-184)** | Anmeldungen eines Termins verwalten und Gruppen und Menüs zuordnen. | — |
| **[Sitzordnung](handbook/16.md#how-184)** | Gäste aus der Liste auf Plätze verteilen und die Belegung prüfen. | — |
| **[Tischbelegung](handbook/16.md#how-184)** | Noch freie Gäste und überbelegte Tische zwischen Gästeliste und Plan erkennen. | — |
| **[Raum- und Lageplan](handbook/16.md#how-184)** | Tische, Reihen, Stände oder Technik auf einer Zeichenfläche mit optionalem Hintergrund platzieren. | — |
| **[Planvorlagen](handbook/16.md#how-184)** | Mit runden Tischen, Theaterreihen, Bankett oder Messeständen starten. | — |
| **[Planvarianten](handbook/16.md#how-184)** | Pläne kopieren, in Vorlagen nutzen, teilen und als PDF ausgeben. | — |
| **[Einsätze](handbook/17.md#how-190)** | Schichten im Wochenplan mit Ort, Anweisung und Material besetzen. | — |
| **[Schichtantworten](handbook/17.md#how-190)** | Einsätze bestätigen oder ablehnen und unbesetzte Schichten nachverfolgen. | — |
| **[Material und Miete](handbook/17.md#how-192)** | Mengen, Lieferanten, Ausgabe und Rückgabe je Termin führen und Listen als CSV oder Excel austauschen. | — |
| **[Rücklaufkontrolle](handbook/17.md#how-192)** | Ausgegebene und zurückgegebene Mengen zählen und fehlende oder beschädigte Teile erkennen. | — |
| **[Dienstleister](handbook/17.md#how-192)** | Partner mit Ansprechpartnern, Gewerk, Logo, Vertragslaufzeit und Konditionen zentral verwalten. | — |
| **[Ressourcen](handbook/17.md#how-195)** | Räume, Fahrzeuge und Technik mit Bestand und Zeitpuffern projektbezogen oder gemeinsam verwalten. | — |
| **[Buchungen](handbook/17.md#how-195)** | Verfügbarkeiten und Überschneidungen prüfen und bei abgesagten Terminen Buchungen freigeben. | — |

<a id="section-10"></a>

## Steuerung, Zeit und Finanzen

<details><summary>Bildschirmfoto · Budgetpositionen</summary>

![Budgetpositionen](images/de-budget.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Ziele](handbook/18.md#how-197)** | Messkriterien, Einheiten, Ausgangswerte, Zielwerte, Fristen und Verantwortliche festhalten. | — |
| **[Fortschritt](handbook/18.md#how-197)** | Messwerte mit Datum erfassen und den Zielstatus begründen. | — |
| **[Risiken](handbook/18.md#how-197)** | Ursachen, mögliche Ereignisse und Auswirkungen bewerten und Gegenmaßnahmen verfolgen. | — |
| **[Statusbericht](handbook/08.md#how-200)** | Aufgaben, Meilensteine, Entscheidungen, Risiken, Budget und Termine zum Drucken oder als PDF bündeln. | — |
| **[Basisplan](handbook/08.md#how-200)** | Termine festhalten und spätere Verschiebungen, Ergänzungen und Ausfälle vergleichen. | — |
| **[Budgetpositionen](handbook/17.md#how-202)** | Planbeträge nach Kategorien gliedern und Aufgaben zuordnen. | — |
| **[Berechnungsbasis](handbook/17.md#how-202)** | Festlegen, ob das Projekt mit Netto- oder Bruttobeträgen arbeitet. | — |
| **[Zusagen](handbook/17.md#how-202)** | Offene Verpflichtungen berücksichtigen und verfügbare Mittel sehen. | — |
| **[Ausgaben](handbook/17.md#how-202)** | Ist-Kosten mit Belegen erfassen und Abweichungen vom Plan prüfen. | — |
| **[Aufgabenkosten](handbook/17.md#how-202)** | Kosten und Zeitaufwand auf Budgetpositionen verteilen und Zeitkosten als Ausgabe übernehmen. | — |
| **[Stundensätze](handbook/18.md#how-207)** | Sätze für die Umrechnung freigegebener Zeiten in Kosten hinterlegen. | — |
| **[Timer](handbook/18.md#how-207)** | Zeit an einer Aufgabe starten und beim Stoppen als Entwurf speichern. | — |
| **[Zeiteinträge](handbook/18.md#how-207)** | Dauer, Tätigkeit und Notiz manuell erfassen und Entwürfe gesammelt einreichen. | — |
| **[Stundenkontingent](handbook/18.md#how-207)** | Monatskontingent und verbrauchte Stunden mit Warnstufen vergleichen. | — |
| **[Abrechnung](handbook/18.md#how-207)** | Kunde, Kostenstelle und Abrechenbarkeit bei Zeiten festhalten. | — |
| **[Nachweise](handbook/18.md#how-207)** | Zeiten auswerten, Korrekturen begründen und Berichte freigeben. | — |
| **[Projektübergreifende Zeiten](handbook/18.md#how-207)** | Zeiten mehrerer Projekte zusammenführen und Leseberechtigungen festlegen. | — |
| **[Aufwandsplanung](handbook/18.md#how-214)** | Stunden auf Zuständige verteilen oder je Person den vollen Aufwand ansetzen. | — |
| **[Verfügbarkeit](handbook/18.md#how-214)** | Arbeitsmuster, Abwesenheiten und Kalendereinflüsse berücksichtigen. | — |
| **[Auslastung](handbook/18.md#how-214)** | In der Arbeitsgruppe aktivieren und Kapazität gegen geplante Arbeit vergleichen. | — |
| **[Werktage](handbook/18.md#how-214)** | Arbeitskalender, Feiertage und Puffer in die Planung einbeziehen. | — |

<a id="section-11"></a>

## Regeln und Vorlagen für Abläufe

<details><summary>Bildschirmfoto · Eigene Regeln</summary>

![Eigene Regeln](images/de-rule.png)

</details>

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Anfragen sortieren](handbook/19.md#how-218)** | Vorgänge nach Formular, Quelle oder Antwort einem Bereich oder einer Person zuweisen. | — |
| **[Erste Reaktion](handbook/19.md#how-218)** | An unbearbeitete Anfragen nach einer Zahl von Werktagen erinnern. | — |
| **[Fristüberwachung](handbook/19.md#how-218)** | An überfällige Freigaben und Entscheidungen erinnern und bei Bedarf eskalieren. | — |
| **[Arbeitspaket](handbook/19.md#how-221)** | Per Schaltfläche eine Aufgabe mit Checkliste erzeugen. | — |
| **[Bereit zur Arbeit](handbook/19.md#how-221)** | Nach Abschluss der Vorgänger Status oder Label setzen und auf startbereite Arbeit hinweisen. | — |
| **[Entwurf prüfen](handbook/19.md#how-221)** | Für eine neue Dateifassung eine passende Prüfaufgabe erstellen. | — |
| **[Änderung angefragt](handbook/19.md#how-221)** | Bei Änderungswünschen verknüpfte Nacharbeit vorbereiten. | — |
| **[Übergabe vorbereiten](handbook/19.md#how-221)** | Angaben prüfen, eine Übergabenotiz und eine Folgeaufgabe erzeugen. | — |
| **[Vor Stichtag erinnern](handbook/19.md#how-221)** | Beteiligte vor einem Meilenstein an offene Vorbereitung erinnern. | — |
| **[Helfer einsetzen](handbook/19.md#how-218)** | Aus einer Formularmeldung eine Einsatzaufgabe anlegen. | — |
| **[Nachbereitung](handbook/19.md#how-221)** | Nach einem Meilenstein ein Auswertungspaket mit eigener Frist anlegen. | — |
| **[Budget prüfen](handbook/19.md#how-218)** | Bei einer Zusage über einem Grenzwert oder Planbetrag eine Prüfung anfordern. | — |
| **[Service weitergeben](handbook/19.md#how-218)** | Bei ausstehender externer Antwort nachfragen und eine Notiz als Entwurf ablegen. | — |
| **[Eigene Regeln](handbook/19.md#how-231)** | Auslöser und Bedingungen für Liste, Bereich oder Label mit bis zu drei Aktionen kombinieren. | — |
| **[Regelaktionen](handbook/19.md#how-231)** | Zuständigkeit, Frist, Label oder Spalte ändern, Hinweise geben oder nächste Schritte anlegen. | — |
| **[Regelvorschau](handbook/19.md#how-231)** | Auslöser, Bedingungen und Folgen vor dem Aktivieren kontrollieren. | — |
| **[Regelprotokoll](handbook/19.md#how-231)** | Regeln pausieren, Läufe prüfen und fehlgeschlagene Ausführungen erneut starten. | — |

<a id="section-12"></a>

## Zugriff und externe Zusammenarbeit

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Projektrollen](handbook/01.md#how-235)** | Projektleitung, Mitgliedern und Gästen passende Rechte zuordnen. | — |
| **[Zugriffsprüfung](handbook/20.md#how-236)** | Nachvollziehen, wodurch eine Person einen Inhalt sehen darf und welche Einschränkungen gelten. | — |
| **[Gastzugang](handbook/21.md#how-237)** | Externe Personen namentlich einladen und nur bestimmte Werkzeuge oder Bereiche öffnen. | — |
| **[Persönliche Einladungen](handbook/21.md#how-237)** | Einzelne Gäste einladen und Rechte später ändern oder entziehen. | — |
| **[Gastansicht](handbook/21.md#how-237)** | Einstieg mit wichtigen Unterlagen, nächsten Schritten und anstehenden Prüfungen gestalten. | — |
| **[Projektlink](handbook/21.md#how-237)** | Zugriff per Link auf Projekt oder Bereiche mit Ansichts-, Kommentar- oder Bearbeitungsrechten einrichten. | — |
| **[Einzelfreigabe](handbook/21.md#how-241)** | Seiten, Journal, Pläne und Ablaufpläne einzeln zugänglich machen. | — |
| **[Freigaberegeln](handbook/21.md#how-241)** | Für das Projekt festlegen, wer Links anlegen darf oder das Teilen pausieren. | — |
| **[Gemeinsame Gastbearbeitung](handbook/21.md#how-241)** | Eine Seite über einen Bearbeitungslink gemeinsam mit namentlich auftretenden Gästen ohne Konto bearbeiten. | — |
| **[Dateifreigabe](handbook/21.md#how-241)** | Dateien und Ordner extern bereitstellen und Freigaben verwalten. | — |
| **[Feste Dateifassung](handbook/21.md#how-241)** | Dateilinks der aktuellen Fassung folgen lassen oder auf eine gewählte Fassung festlegen. | — |
| **[Aufgabenfreigabe](handbook/21.md#how-241)** | Bei geteilten Aufgaben sichtbare Eigenschaften und Dateien auswählen. | — |
| **[Freigabeumfang](handbook/21.md#how-241)** | Personen, Kommentare, Unteraufgaben und Eigenschaften vor dem Teilen in der Vorschau prüfen. | — |
| **[Linkschutz](handbook/21.md#how-237)** | Laufzeit und Passwort für unterstützte Links festlegen oder Zugriff widerrufen. | — |
| **[Gastgestaltung](handbook/21.md#how-237)** | Externen Seiten eigenes Erscheinungsbild geben. | — |
| **[Kontaktfreigabe](handbook/20.md#how-236)** | Für Gäste und Externe festlegen, wer im Chat erreichbar ist. | — |
| **[Externe Zugriffe](handbook/21.md#how-250)** | Einladungen, Gastkonten, Freigabelinks, Kalender-Abos und Webhooks prüfen und einzeln beenden. | — |
| **[Notfallsperre](handbook/21.md#how-250)** | Externe Zugriffe eines Projekts mit Vorschau und protokolliertem Grund gemeinsam sperren. | — |
| **[Administrativer Notfallzugriff](handbook/21.md#how-250)** | Projekte ohne Leitung erkennen und begründeten Zugriff protokollieren. | — |
| **[Richtlinien](handbook/20.md#how-236)** | Funktionen wie Gäste, öffentliche Links, API, KI und externe Speicher je Arbeitsgruppe begrenzen. | — |

<a id="section-13"></a>

## Integrationen und Schnittstellen

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[API-Zugänge](handbook/25.md#how-254)** | Persönliche Tokens für lesenden oder ändernden Zugriff erstellen und widerrufen. | — |
| **[MCP](handbook/25.md#how-254)** | Agenten über `/mcp` mit einem API-Token verbinden. Der Token begrenzt Lese- und Änderungsrechte. | — |
| **[MCP-Lesewerkzeuge](handbook/25.md#how-254)** | Projekte und Aufgaben auflisten und öffnen, Inhalte suchen und Mein Tag abrufen. | — |
| **[MCP-Schreibwerkzeuge](handbook/25.md#how-254)** | Mit Schreibberechtigung Aufgaben erstellen oder ändern, kommentieren und Checklisten ergänzen. | — |
| **[Webhooks](handbook/25.md#how-258)** | Projekt-Ereignisse an HTTPS-Ziele senden und mit einem Signaturschlüssel prüfen. Private Ziele in Produktion gesperrt lassen. | `WERFT_WEBHOOK_ALLOW_PRIVATE` |
| **[Microsoft Teams](handbook/25.md#how-258)** | Projektmeldungen über eine in Werft hinterlegte Kanaladresse versenden. | — |
| **[Google Chat](handbook/25.md#how-258)** | Einen Google-Chat-Bereich über dessen Webhook verbinden. | — |
| **[Slack](handbook/25.md#how-258)** | Benachrichtigungen an einen Kanal mit eingehendem Webhook senden. | — |
| **[Arbeitsgruppenkanal](handbook/25.md#how-258)** | Eine gemeinsame Zieladresse für Meldungen mehrerer Projekte festlegen. | — |
| **[Jira](handbook/25.md#how-263)** | Jira Cloud oder Data Center in der Verwaltung für Lesezugriff verbinden und Vorgänge verknüpfen oder importieren. | — |
| **[KaBa-Import](handbook/05.md#how-75)** | Übernahme vorab prüfen und auf nicht übertragbare Inhalte achten. | — |
| **[Dienstkonten](handbook/26.md#how-129)** | Gemeinsame Laufwerkszugänge für Projekte verwalten und den Zugriff begrenzen. | — |

<a id="section-14"></a>

## KI-Assistent und Werkzeuge

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Anbieter und Modelle](handbook/25.md#how-266)** | In der Instanzverwaltung einen OpenAI-kompatiblen Dienst, Azure OpenAI oder die Claude-API einrichten und Modelle auswählen. Freigabe der Arbeitsgruppe beachten. | — |
| **[Modellzuordnung](handbook/25.md#how-266)** | Getrennte Modelle für Assistenz, Lesen, Schreiben, Planung und Hintergrundaufgaben auswählen. | — |
| **[Freigabe des Assistenten](handbook/25.md#how-266)** | Zugriff auf Chat, Erwähnungen und Journal für ausgewählte Personen festlegen. | — |
| **[Assistent im Chat](handbook/25.md#how-266)** | Fragen im Assistentenchat stellen oder den Assistenten in unterstützten Unterhaltungen erwähnen. | — |
| **[Schreibhilfe](handbook/25.md#how-270)** | Markierte Texte überarbeiten und Formulierungen vorschlagen lassen. | — |
| **[Zusammenfassungen](handbook/25.md#how-270)** | Aufgaben, Notizen und Projektstände zusammenfassen. | — |
| **[Aufgabenvorschläge](handbook/25.md#how-270)** | Arbeitsschritte vorschlagen oder Aufgaben aus Texten herauslesen und vor der Übernahme prüfen. | — |
| **[Dateianalyse](handbook/25.md#how-270)** | Unterstützte Dateien als Grundlage für Antworten und Auswertungen nutzen. | — |
| **[PDF-Texterkennung](handbook/25.md#how-270)** | Vorhandenen Text aus PDF-Dateien auslesen. Ein abweichender Programmpfad erfordert eine eigene Serverkonfiguration. | `WERFT_PDFTOTEXT_BIN` |
| **[Projektplanung](handbook/25.md#how-275)** | Einen Projektplan aus einer Beschreibung und Material entwerfen. | — |
| **[Sitzungsvorbereitung](handbook/25.md#how-275)** | Eine Agenda aus dem Projektkontext entwerfen. | — |
| **[Protokollentwurf](handbook/25.md#how-275)** | Sitzungsinhalte zu einem Protokoll verarbeiten. | — |
| **[Berichtsentwurf](handbook/25.md#how-275)** | Projektinformationen als Entwurf für einen Statusbericht bündeln. | — |
| **[KI-Statusvorschlag](handbook/25.md#how-275)** | Aus Fristen, Meilensteinen und offenen Entscheidungen eine Einschätzung entwerfen. | — |
| **[KI-Journal](handbook/25.md#how-275)** | Aktivitäten zu Journalnotizen und wiederkehrenden Zusammenfassungen verdichten. | — |
| **[KI-Formularentwurf](handbook/25.md#how-281)** | Fragen und Struktur für ein neues Formular vorschlagen lassen. | — |
| **[Formularauswertung](handbook/25.md#how-281)** | Eingegangene Antworten zusammenfassen und auswerten. | — |
| **[Eingangssortierung](handbook/25.md#how-281)** | Anfragen zur weiteren Bearbeitung einordnen lassen. | — |
| **[Antwortentwurf](handbook/25.md#how-281)** | Eine Antwort anhand ausgewählter Quellen formulieren und vor dem Senden prüfen. | — |

<a id="section-15"></a>

## Administration und Datenschutz

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Kontenverwaltung](handbook/23.md#how-2)** | Profile, Mitgliedschaften, E-Mail-Wechsel, Passwortmails und aktive Sitzungen verwalten. | — |
| **[Delegation](handbook/23.md#how-2)** | Einzelne Verwaltungsrechte wie Kontenpflege und Audit-Einsicht übertragen. | — |
| **[OpenID Connect](handbook/26.md#how-287)** | Mehrere Anmeldeanbieter mit eigener Beschriftung in der Verwaltung einrichten. | — |
| **[SAML](handbook/26.md#how-287)** | Firmenanmeldung mit Identitätsanbieter und Signaturzertifikat einrichten. | — |
| **[SCIM](handbook/26.md#how-287)** | In der Arbeitsgruppe Zugangsdaten erzeugen und Konten automatisiert bereitstellen oder sperren. | — |
| **[Datenauskunft](handbook/23.md#how-290)** | Eigene personenbezogene Daten exportieren oder eine Auskunft administrativ vorbereiten. | — |
| **[Kontolöschung](handbook/23.md#how-290)** | Auswirkungen prüfen und ein Konto selbst oder administrativ entfernen. | — |
| **[Erscheinungsbild](handbook/23.md#how-2)** | Marke, Bilder und Vorlagenangebot für die Instanz anpassen. | — |
| **[Branchenvorgaben](handbook/23.md#how-2)** | Relevante Branchen für den Vorlagenkatalog einstellen. | — |
| **[Aufbewahrung von Anfragen](handbook/15.md#how-172)** | Löschfristen für Vorgänge festlegen und fällige Daten bereinigen. | — |
| **[Audit-Protokoll](handbook/23.md#how-290)** | Aktivitäten prüfen, filtern und exportieren. Die Vorgabe für die Aufbewahrung beträgt 365 Tage. | `WERFT_AUDIT_DAYS` |
| **[Versandprotokoll](handbook/23.md#how-290)** | Zustellungen und Fehler prüfen und Aufbewahrung und Betreffspeicherung festlegen. Diese beiden Overrides werden im Standard-Stack nicht übergeben. | `WERFT_DELIVERY_DAYS` `WERFT_DELIVERY_SUBJECTS` |
| **[Sicherheitsmeldungen](handbook/23.md#how-290)** | Warnungen und Empfänger in der Verwaltung festlegen. Erfordert Mailversand. Die beiden Overrides sind im Standard-Stack nicht durchgereicht. | `WERFT_SECURITY_ALERTS` `WERFT_SECURITY_ALERT_TO` |

<a id="section-16"></a>

## Installation und Betrieb

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **[Basisinstallation](handbook/26.md#how-1)** | Öffentliche Browser-Adresse, dauerhaftes App-Geheimnis und Datenbankpasswort sind in Compose erforderlich. | `WERFT_URL` `WERFT_SECRET` `DB_PASSWORD` |
| **[Docker und Portainer](handbook/26.md#how-1)** | Feste Version aus Compose verwenden oder für die neueste stabile Version das Image auf ghcr.io/struexio/werft:latest setzen. | `WERFT_IMAGE` |
| **[Ports](handbook/26.md#how-1)** | Host-Port ändern, etwa auf 9080. Intern bleibt Port 3000. Die URL enthält den öffentlich sichtbaren Port. | `WERFT_PORT` `WERFT_URL` |
| **[Reverse Proxy](handbook/26.md#how-1)** | Vertrauenswürdige Proxys, Client-IP-Header und bei Bedarf weitere Ursprünge festlegen. | `WERFT_TRUSTED_PROXIES` `WERFT_CLIENT_IP_HEADER` `WERFT_TRUSTED_ORIGINS` |
| **[Datenbank](handbook/26.md#how-302)** | PostgreSQL-Datenbank, Benutzer und Verbindungspool pro Prozess konfigurieren. | `DB_DATABASE` `DB_USERNAME` `WERFT_DB_POOL` |
| **[Externe Datenbank](handbook/26.md#how-302)** | Bei eigener Serverkonfiguration eine Verbindungsadresse oder einzelne Werte und bei Bedarf TLS mit CA-Datei angeben. Der Standard-Stack nutzt den internen PostgreSQL-Dienst. | `DATABASE_URL` `DB_HOST` `DB_PORT` `DB_SSLMODE` `DB_SSL_CA` |
| **[Sicherungen](handbook/26.md#how-304)** | Datenbank und lokale Dateien beim Start und täglich sichern. Zeit, Zeitzone und lokale Aufbewahrung festlegen. | `BACKUP_TIME` `TZ` `BACKUP_KEEP_DAYS` |
| **[Sicherungsstatus](handbook/26.md#how-304)** | Separat gemountete Statusdatei eines eigenen Sicherungsjobs auswerten. Der enthaltene Dienst erzeugt sie nicht. | `WERFT_BACKUP_STATUS_FILE` |
| **[Betriebsübersicht](handbook/26.md#how-306)** | Dienstzustand, Speicher, Grenzwerte und Postfachabruf kontrollieren. | — |
| **[Upload-Grenzen](handbook/26.md#how-306)** | Wirksame Größenlimits für Anhänge, Formulare, Bilder, Importe und Mail prüfen. | — |
| **[Aufbewahrungsvorschau](handbook/26.md#how-306)** | Auswirkungen kürzerer Aufbewahrungsfristen vorab prüfen. | — |
| **[Prometheus](handbook/26.md#how-306)** | Zugriff auf /metrics in der Verwaltung oder mit einem festen Bearer-Token einrichten. | `WERFT_METRICS_TOKEN` |
| **[Bereitschaft](handbook/26.md#how-306)** | Über /api/health/ready die Version und Bereitschaft prüfen. Beim Herunterfahren Zeit zur Umleitung geben. | `WERFT_SHUTDOWN_DRAIN_SECONDS` |
| **[Eigenbetrieb ohne Image](handbook/26.md#how-302)** | Datenpfad, öffentliche Dateien, Versionsanzeige und Laufzeitumgebung setzen. Das offizielle Image setzt diese Werte selbst. | `WERFT_DATA_DIR` `WERFT_PUBLIC_DIR` `WERFT_VERSION` `NODE_ENV` |
