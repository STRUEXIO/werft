# Werft im Überblick

[English](features.md) · [Betriebshandbuch](operations.de.md) · [ENV-Vorlage](../.env.example) · [Docker Compose](../docker-compose.yml)

In der Projektleitung kannst du über **Werkzeuge verwalten** weitere Funktionen einschalten. Was du siehst, hängt auch von deiner Rolle, dem Bereich und den Richtlinien deiner Arbeitsgruppe ab.

**Konfiguration lesen** · Für die Standardinstallation sind `WERFT_URL`, `WERFT_SECRET` und `DB_PASSWORD` erforderlich. Ein Strich bedeutet, dass es für diese Funktion keine eigene zusätzliche Umgebungsvariable gibt. Bei Integrationen können dennoch Zugangsdaten in der Oberfläche nötig sein. Die dritte Spalte nennt sowohl notwendige Anschlüsse als auch optionale Vorgaben und Grenzwerte. Trage Serverwerte in der privaten `.env` oder in Portainer als Stack-Variablen ein und stelle den Stack neu bereit. Hinweise zu eigenen Serverkonfigurationen gelten außerhalb des unveränderten Compose-Stacks.

**Schnelleinstieg** · Für Mail kannst du alternativ die Instanzverwaltung nutzen. Richte KI, Jira, Firmenanmeldung und externe Laufwerke direkt in Werft ein. Der KI-Assistent benötigt einen eigenen Anbieter. Prüfe vorab, welche Inhalte an den Anbieter gehen dürfen.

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

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Ersteinrichtung** | Erstes Konto und erste Arbeitsgruppe anlegen. Ohne festen Schlüssel steht der zufällige Schlüssel im privaten App-Log. | `WERFT_SETUP_KEY` `WERFT_ADMIN_EMAIL` |
| **Instanzname** | Die Installation für Mitglieder benennen. | `WERFT_INSTANCE_NAME` |
| **Sprache** | Deutsch oder Englisch wählen. Die Serversprache greift bei fehlender persönlicher Wahl und in E-Mails. | `WERFT_LANGUAGE` |
| **Anmeldung** | E-Mail und Passwort nutzen, eine Einladung annehmen oder den Kontozugang wiederherstellen. | — |
| **Anmeldelink** | Per E-Mail einen Zugang ohne Passworteingabe anfordern. Mailversand vorausgesetzt. | `SMTP_HOST` |
| **Erneute Bestätigung** | Sensible Kontoänderungen mit Passwort oder frischem Anmeldelink bestätigen. | — |
| **Passkeys** | Passkeys für die Anmeldung mit einem Gerät registrieren und entfernen. | — |
| **Firmenkonto** | Ein persönliches Konto mit einem eingerichteten Anmeldeanbieter verbinden. | — |
| **Profil** | Anzeigenamen, Profilbild und Kontodaten bearbeiten. | — |
| **Darstellung** | Oberfläche und Anzeige der Aufgabendetails persönlich anpassen. | — |
| **Installation als App** | Werft auf dem Startbildschirm oder Desktop ablegen und mobil verwenden. | — |
| **Lobby** | Projekte als Karten organisieren und über Ordner wiederfinden. | — |
| **Lobby-Widgets** | Persönliche Übersichten zusammenstellen und Darstellung, Inhalt und Hintergrund anpassen. | — |
| **Persönliche Karten** | Notizzettel, Uhrzeit und den eingerichteten Assistenten als Widgets nutzen. | — |
| **Projektlage** | Neuigkeiten, wartende Anfragen, Aufgaben und Termine projektübergreifend anzeigen. | — |
| **Schnelleingabe und Ablage** | Direkt aus der Lobby Arbeit erfassen und Material ablegen. | — |
| **Projektzeitachse** | Laufzeiten mehrerer Projekte nebeneinander betrachten. | — |
| **Projektwechsler** | Zwischen Projekten wechseln und kürzlich verwendete Inhalte wiederfinden. | — |
| **Befehlspalette** | Aktionen und Ziele über die Tastatur suchen und starten. | — |
| **Tastaturkürzel** | Tastenhilfe öffnen und häufige Aktionen ohne Maus ausführen. | — |
| **Offline-Status** | Den letzten geladenen Stand sehen und wartende Änderungen nach Wiederverbindung synchronisieren. | — |
| **Speicherstatus** | Noch ausstehende Änderungen und Konflikte bei paralleler Bearbeitung erkennen. | — |
| **Suche** | Inhalte und Aktivitäten mit Filtern und Fundort aufrufen. | — |
| **Hinweise und Hilfe** | Passende nächste Schritte einblenden, Hinweise abschalten und die Hilfe öffnen. | — |

<a id="section-2"></a>

## Arbeitsgruppen und Projekte

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Arbeitsgruppen** | Getrennte Projektbestände erstellen, konfigurieren und bei Bedarf auflösen. | — |
| **Lebenszyklus** | Arbeitsgruppen verwalten und vor der Löschung betroffene Inhalte prüfen. | — |
| **Teams** | Mitglieder gruppieren und Zugriffe über Teams organisieren. | — |
| **Teamübernahme** | Ein Team als Auswahl für mehrere Projektmitgliedschaften nutzen. | — |
| **Teamarchiv** | Nicht mehr verwendete Teams archivieren und in der Verwaltung wiederfinden. | — |
| **Einladungen** | Links kopieren oder per E-Mail verschicken und ausstehende Einladungen verwalten. | — |
| **Projektanlage** | Leer oder mit einem Projektplan beginnen und Zeitraum sowie Gestaltung wählen. | — |
| **Projektstatistik** | Fortschritt, offene Arbeit und überfällige Aufgaben in Kennzahlen vergleichen. | — |
| **Zweck und Phase** | Projektziel im Kopf anzeigen und zwischen geplant, laufend und abgeschlossen unterscheiden. | — |
| **Datenhinweis** | Am Projektkopf darauf hinweisen, welche Daten nicht erfasst werden sollen. | — |
| **Vorlagenkatalog** | Pläne nach Branche oder Einsatzgebiet auswählen und vorab ansehen. | — |
| **Projektplan** | Bausteine, Rollen und zeitliche Bezugspunkte einer Vorlage anpassen. | — |
| **Eigene Vorlagen** | Wiederverwendbare Bausteine und eigene Projektvorlagen speichern. | — |
| **Vorlagenprüfung** | Vor dem Teilen einer Vorlage auf auffällige Inhalte prüfen. | — |
| **Vorlagenfassungen** | Eine Vorlage für die Arbeitsgruppe veröffentlichen und Änderungen zunächst als Entwurf behalten. | — |
| **Duplizieren** | Ein Projekt als Ausgangspunkt für ein weiteres verwenden. | — |
| **Projektübertragung** | Ein Projekt in eine andere Arbeitsgruppe verschieben. | — |
| **Gestaltung** | Titelbild, Farben, Symbole und Projektkopf anpassen. | — |
| **Werkzeuge** | Benötigte Projektmodule zuschalten und die Werkzeugleiste anpassen. | — |
| **Übersicht** | Kennzahlen, angeheftete Inhalte, offene Rückmeldungen und Werkzeugkarten anordnen. | — |
| **Projektstatus** | Fortschritt und Handlungsbedarf mit einer kurzen Begründung festhalten. | — |
| **Signale** | Blockierte Arbeit und ausstehende Entscheidungen erkennen. | — |
| **Bereiche** | Projektinhalte in Bereiche und Unterbereiche gliedern und sortieren. | — |
| **Bereichskoordination** | Verantwortung für Team und Unterbereiche gezielt delegieren. | — |
| **Sichtbarkeit** | Teamzugriff begrenzen und persönliche Inhalte im privaten Bereich halten. | — |
| **Bereichswechsel** | Aufgaben, Dateien, Seiten, Themen, Kontakte und Vorgänge verschieben und Zugriffsänderungen prüfen. | — |
| **Archiv** | Abgeschlossene Projekte aus der aktiven Ansicht nehmen und wieder öffnen. | — |
| **Papierkorb** | Gelöschte Projekte und Inhalte prüfen, wiederherstellen oder endgültig entfernen. | — |

<a id="section-3"></a>

## Aufgaben und Ansichten

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Schnellerfassung** | Aufgaben direkt in Listen anlegen, aus Text einfügen oder aus Dateien erstellen. | — |
| **Listen und Abschnitte** | Aufgaben gliedern, sortieren und per Ziehen neu anordnen. | — |
| **Listendesign** | Farben, Symbole und sichtbare Informationen je Liste wählen. | — |
| **Zuordnung** | Verantwortliche, Beteiligte und Kontakte ohne Werft-Konto festhalten. | — |
| **Labels und Priorität** | Arbeit kennzeichnen und nach Dringlichkeit ordnen. | — |
| **Aufgabenschlüssel** | Aufgaben über Projektkürzel und Nummer finden und direkte Links kopieren. | — |
| **Eigene Felder** | Zusätzliche strukturierte Angaben erfassen und in Ansichten nutzen. | — |
| **Beschreibung** | Formatierten Text, Links und eingebettete Inhalte gemeinsam bearbeiten. | — |
| **Codeblöcke** | Code formatiert einfügen und als Block kopieren. | — |
| **Aufgabengestaltung** | Aufgaben mit Bild, Symbol und Farbe visuell unterscheiden. | — |
| **Detailansicht** | Aufgaben angedockt oder im Vollbild öffnen und zwischen Details wechseln. | — |
| **Checklisten** | Einzelne Schritte abhaken und verbleibende Punkte verfolgen. | — |
| **Unteraufgaben** | Größere Aufgaben in einzeln bearbeitbare Aufgaben zerlegen. | — |
| **Planung** | Start, Fälligkeit, Dauer und Meilensteine festlegen. | — |
| **Terminbindung** | Fristen relativ zu einem Termin verschieben oder die Bindung lösen. | — |
| **Wiederholungen** | Regeln für wiederkehrende Aufgaben und deren nächste Termine festlegen. | — |
| **Abhängigkeiten** | Vorgänger und Nachfolger verknüpfen und blockierte Aufgaben erkennen. | — |
| **Zusammenhänge** | Verwandte Aufgaben und andere Projektinhalte direkt verknüpfen. | — |
| **Zitate** | Aussagen mit Kontext und Herkunft in der Aufgabe sichern. | — |
| **Statusregeln** | Pro Liste eigene Abläufe und Voraussetzungen für Spaltenwechsel festlegen. | — |
| **Abschluss** | Arbeit erledigen, erneut öffnen und den nächsten Schritt wählen oder zurückstellen. | — |
| **Mehrfachauswahl** | Mehrere Aufgaben gemeinsam ändern oder verschieben. | — |
| **Aufgaben aus Anhängen** | Eine oder mehrere Dateien per Ziehen übernehmen und daraus Arbeit anlegen. | — |
| **Projektwechsel** | Aufgaben in ein anderes Projekt übertragen. | — |
| **Rückgängig** | Unterstützte Bearbeitungsschritte zurücknehmen. | — |
| **Kommentare** | Rückfragen, Antworten und Erwähnungen an der Aufgabe sammeln. | — |
| **Kommentar als Aufgabe** | Aus einer Rückmeldung eine verknüpfte Aufgabe erstellen. | — |
| **Verlauf** | Änderungen und Arbeitsstand im Aufgabenprotokoll nachvollziehen. | — |
| **Aktivitätsverlauf** | Frühere Projektaktivitäten nachladen und zum betroffenen Inhalt zurückkehren. | — |
| **Folgen** | Änderungen an ausgewählten Aufgaben abonnieren. | — |
| **Liste** | Offene und erledigte Arbeit zeilenweise bearbeiten. | — |
| **Board** | Karten zwischen Spalten bewegen und Status sichtbar machen. | — |
| **Spaltenlimits** | Eine Höchstzahl gleichzeitiger Karten festlegen und Überschreitungen im Board oder beim Import erkennen. | — |
| **Tabelle** | Eigenschaften über Spalten vergleichen und direkt bearbeiten. | — |
| **Kalender** | Aufgaben nach Datum überblicken und zeitlich einordnen. | — |
| **Zeitachse** | Zeiträume, Meilensteine und Abhängigkeiten grafisch planen. | — |
| **Gespeicherte Ansichten** | Filter und Sortierungen wiederverwenden. | — |
| **Import** | CSV, Excel, Planner-Exporte und eingefügte Tabellen vor der Übernahme zuordnen. | — |
| **Export** | Unterstützte Ansichten als Excel oder CSV ausgeben oder über den Druckdialog als PDF sichern. | — |

<a id="section-4"></a>

## Mein Tag, Kalender und Benachrichtigungen

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Mein Tag** | Aufgaben aus mehreren Projekten sammeln und direkt bearbeiten. | — |
| **Tagesansicht anpassen** | Fokus, Agenda, wartende und erledigte Arbeit als Blöcke einblenden und nach Projekt filtern. | — |
| **Tagesplanung** | Aufgaben in Zeitblöcke einplanen und Puffer vor und nach Terminen berücksichtigen. | — |
| **OAuth-Rückleitung** | Bei Google und Microsoft die öffentliche Werft-Adresse mit dem Pfad `/api/me/planning/oauth/callback` registrieren. | `WERFT_URL` |
| **Kalenderquellen** | Mehrere Kalender einblenden und je Quelle festlegen, ob Termine Zeit blockieren. | — |
| **Kalenderschlüssel** | Verbindungsdaten schützen. Ohne eigenen Schlüssel wird der Schlüssel aus WERFT_SECRET abgeleitet. Bestehende Werte beibehalten. | `WERFT_PLAN_KEY` |
| **Google Calendar** | In der Tagesplanung verbinden. OAuth-Zugang je Verbindung oder als Instanzvorgabe hinterlegen. | `WERFT_PLAN_GOOGLE_CLIENT_ID` `WERFT_PLAN_GOOGLE_CLIENT_SECRET` |
| **Microsoft und Outlook** | Kalender in der persönlichen Planung verbinden. OAuth-Daten je Verbindung oder zentral einrichten. | `WERFT_PLAN_MICROSOFT_CLIENT_ID` `WERFT_PLAN_MICROSOFT_CLIENT_SECRET` |
| **ICS und CalDAV einlesen** | Externe Kalender über eine Adresse anbinden. Nur vertrauenswürdige interne HTTPS-Hosts bei Bedarf zusätzlich zulassen. | `WERFT_PLAN_ALLOW_HOSTS` |
| **Projektkalender abonnieren** | Persönliche ICS-Adresse für sichtbare Fristen, Termine und Meilensteine erzeugen. Das Abo ist nur lesbar. | — |
| **Aufgaben per CalDAV** | Zugang für Aufgaben-Apps erstellen, Projektlisten und Mein Tag auswählen, Lese- oder Schreibumfang festlegen und Zugang widerrufen. | — |
| **Geräteprofil** | CalDAV-Profil zur Einrichtung auf Apple-Geräten herunterladen. | — |
| **Posteingang** | Benachrichtigungen sammeln, prüfen und zum Ursprung springen. | — |
| **Antwort per Mail** | Auf Benachrichtigungen per E-Mail reagieren. Plus-Adressierung und Mailabruf konfigurieren. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **Erinnerungen** | An anstehende Arbeit erinnern lassen und Hinweise zurückstellen. | — |
| **Benachrichtigungsregeln** | Persönliche Kanäle und zentrale Vorgaben für Ereignisse wählen. | — |
| **Push** | Benachrichtigungen auf unterstützten Geräten nach Browserfreigabe empfangen. HTTPS und ausgehende Verbindung erforderlich. | — |
| **Sofortmail und Zusammenfassung** | Einzelmeldungen oder gebündelte Berichte wählen. Erfordert den unten beschriebenen Mailversand. | `SMTP_HOST` |
| **Versandrhythmus** | Die Zusammenfassung täglich oder wöchentlich am Montag senden lassen. | `SMTP_HOST` |

<a id="section-5"></a>

## Dateien und Medien

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Ablage** | Dateien hochladen, in Ordnern organisieren und in Raster oder Liste ansehen. | `WERFT_MAX_UPLOAD_MB` |
| **Organisation** | Dateien markieren, sortieren, verschieben, mit Tags versehen und stapelweise bearbeiten. | — |
| **Dateiansichten** | Eigene oder gemeinsame Ansichten der Ablage speichern. | — |
| **Text und Markdown** | Textdateien erstellen, bearbeiten und Markdown als Vorschau lesen. | — |
| **Weblinks** | Externe Seiten als verlinktes Material in der Ablage ablegen. | — |
| **Linkverlauf** | Geänderte Zieladressen als neue Fassung speichern und vorherige Adressen nachvollziehen. | — |
| **Linkabruf** | In der Administration erlauben, dass Werft Titel abruft und Erreichbarkeit prüft. | — |
| **Dateiversionen** | Neue Fassungen hochladen und Rückmeldungen der jeweiligen Fassung zuordnen. | — |
| **Dateikommentare** | Anmerkungen an eine Dateifassung hängen und Antworten verfolgen. | — |
| **Medienvorschau** | Bilder, PDF, Audio und Video in der Dateiübersicht prüfen. | — |
| **Markierungen** | Stellen in Plänen und Medien markieren, kommentieren und als Aufgabe mit Vorschau verfolgen. | — |
| **Office-Vorschau** | Office-Dateien für die Ansicht konvertieren. Größe, Seitenzahl und Laufzeit begrenzen. | `WERFT_OFFICE_PREVIEW` `WERFT_OFFICE_BIN` `WERFT_PREVIEW_MAX_MB` `WERFT_PREVIEW_MAX_PAGES` `WERFT_PREVIEW_TIMEOUT_S` |
| **Protokolle vor Ort** | Prüfpunkte aus Vorlagen bewerten, Fotos und Notizen ergänzen und Beteiligte am Gerät unterschreiben lassen. | — |
| **Abschlussprotokoll** | Das Protokoll abschließen und als PDF im gewählten Ordner ablegen. Danach ist es nicht mehr bearbeitbar. | — |
| **Mängelverfolgung** | Beanstandete Punkte mit ihren Fotos in einzelne Aufgaben übernehmen. | — |
| **Lokale Dateiablage** | Hochgeladene Dateien im persistenten App-Volume speichern und gelöschte Anhänge befristet wiederherstellen. | `WERFT_TRASH_DAYS` |
| **S3-Speicher** | Vorhandenen Bucket für Uploads verwenden. Bucket und Zugangsdaten einrichten, Endpunkt und Region beim Anbieter prüfen. | `WERFT_S3_BUCKET` `WERFT_S3_ACCESS_KEY` `WERFT_S3_SECRET_KEY` `WERFT_S3_ENDPOINT` `WERFT_S3_REGION` `WERFT_S3_PREFIX` `WERFT_S3_PATH_STYLE` |
| **Speicherverwaltung** | Lokales Volume oder S3 in der Verwaltung wählen. Ein per Umgebung gesetzter Bucket legt das Backend fest. | `WERFT_S3_BUCKET` |
| **Externe Laufwerke** | OneDrive, SharePoint, OpenCloud, Nextcloud oder WebDAV in der Verwaltung für Arbeitsgruppen zulassen. | — |
| **Dateien verknüpfen oder kopieren** | Persönliches Laufwerk verbinden und nach den Vorgaben des Dienstes Dateien auswählen. | — |

<a id="section-6"></a>

## Notizen, Wiki und Journal

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Seitenbaum** | Seiten und Unterseiten anlegen, per Ziehen sortieren und verschieben. | — |
| **Metadaten** | Notizen über Datum, Tags, Vorlagen und Filter organisieren. | — |
| **Gemeinsamer Editor** | Seiten gemeinsam bearbeiten, Text formatieren und Überschriften für die Gliederung setzen. | — |
| **Hervorhebungen** | Hinweisboxen, Textfarben und Markierungen einsetzen. | — |
| **Einbettungen** | Medien, Projektmaterial und Verweise auf andere Seiten einfügen. | — |
| **Sitzungsprotokoll** | Unterlagen neben der Notiz öffnen und Ergebnisse festhalten. | — |
| **Seitenkommentare** | Feedback direkt im Zusammenhang mit der Notiz bearbeiten. | — |
| **Versionen** | Bearbeitungsstände prüfen und frühere Fassungen wiederherstellen. | — |
| **Wissenspflege** | Verknüpfungen und Seitenstruktur eines Wikis prüfen. | — |
| **Wiki-Startseite** | Eine Einstiegsseite auswählen und den Seitenbaum durchsuchen. | — |
| **Seitenprüfung** | Eine zuständige Person für die regelmäßige inhaltliche Prüfung einer Seite benennen. | — |
| **Rückverweise** | Verlinkende Seiten und direkte Verweise auf Abschnitte einer Seite finden. | — |
| **Wiki-Transfer** | Seitenpakete exportieren und Importe aus ZIP, Markdown, Text, HTML oder DOCX vorab prüfen. | — |
| **Projektjournal** | Rückmeldungen und Ereignisse chronologisch mit verknüpften Projektinhalten dokumentieren. | — |
| **Journal teilen** | Einträge kommentieren, als fortlaufendes Protokoll exportieren und per Link freigeben. | — |

<a id="section-7"></a>

## Kommunikation, Freigaben und Entscheidungen

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Themen** | Gespräche nach Sachverhalt ordnen und geklärte Punkte in Arbeit überführen. | — |
| **Projektchat** | Im Projekt kurze Nachrichten austauschen und Beteiligte ansprechen. | — |
| **Direktnachrichten und Gruppen** | Einzelgespräche und Gruppenunterhaltungen außerhalb eines Themas führen. | — |
| **Präsenz** | Status, Lesebestätigungen und Schreibaktivität sehen. | — |
| **Chat in Arbeit umwandeln** | Inhalte aus Nachrichten als verbindliche Arbeit festhalten. | — |
| **Abnahme** | Aufgaben, Notizen oder konkrete Dateifassungen mit Nachricht und optionaler Frist zur Prüfung senden. | — |
| **Mehrstufige Freigabe** | Pro Stufe eine oder alle Zustimmungen verlangen. Änderungen stoppen das laufende Verfahren. | — |
| **Freigaberegister** | Offene und erledigte Prüfungen samt Ergebnis und geprüfter Fassung nachverfolgen. | — |
| **Entscheidungen** | Eine Entscheidung anfordern und das Ergebnis im Projekt festhalten. | — |
| **Abstimmungen** | Optionen sammeln, Stimmen abgeben, Abstimmungen schließen oder wieder öffnen. | — |
| **Terminfindung** | Terminvorschläge intern oder über einen externen Abstimmungslink vergleichen. | — |

<a id="section-8"></a>

## Anfragen, Formulare und Mail

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Vorgänge** | Anfragen prüfen, Zuständigkeit festlegen, Status ändern oder Spam abweisen. | — |
| **Vorgang als Aufgabe** | Verknüpfte Arbeit mit Herkunft anlegen und vorhandene Folgeaufgaben wiederfinden. | — |
| **Formularentwurf** | Felder und Fragen zusammenstellen, Vorschau prüfen und das Formular öffnen oder pausieren. | — |
| **Formularvorlagen** | Mit Vorlagen für Workshop, Helfer, Briefing oder Service beginnen. | — |
| **Feldtypen** | Text, E-Mail, Telefon, Datum, Zahlen, Auswahl, Dateien, Bestätigungen und Einwilligungen abfragen. | — |
| **Bedingte Felder** | Abschnitte, Pflichtfelder, Folgefragen und Grenzen für Zahlen konfigurieren. | — |
| **Mailbestätigung** | Einreichungen erst nach Klick auf den Bestätigungslink annehmen. Pflichtfeld für E-Mail und Versand einrichten. | `SMTP_HOST` |
| **Spamschutz** | Optional eine lokale Rechenaufgabe im Browser vor dem Absenden lösen lassen. | — |
| **Feldzuordnung** | Antworten in Fälligkeit, Priorität, Labels oder eigene Aufgabenfelder übernehmen. | — |
| **Antwortexport** | Formulareingänge als Excel-Datei herunterladen. | — |
| **Öffentliche Einreichung** | Ohne Projektkonto mobil einreichen und eine Quittungsnummer erhalten. Doppelte Übermittlungen werden erkannt. | — |
| **Statusabfrage** | Den freigegebenen Bearbeitungsstand über die öffentliche Statusseite prüfen. | — |
| **Anmeldung aus Anfrage** | Formulardaten in Kontakte und Veranstaltungsanmeldungen übernehmen. | — |
| **Mailversand** | SMTP für Einladungen, Anmeldelinks, Benachrichtigungen und Antworten einrichten. Ohne Host bleibt der Versand aus. | `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` |
| **Mailverwaltung** | SMTP und IMAP direkt in der Verwaltung einrichten und testen. Gespeicherte Einstellungen ersetzen die jeweiligen Umgebungswerte. | — |
| **Projektpostfach** | IMAP-Host und Basisadresse gemeinsam angeben. Ein Postfach mit Plus-Adressierung ordnet Nachrichten den Projekten zu. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` `IMAP_PORT` `IMAP_SECURE` `IMAP_USER` `IMAP_PASSWORD` `IMAP_MAILBOX` `IMAP_POLL_SECONDS` |
| **Postfachabruf** | Das eingerichtete Postfach manuell abrufen oder das Abfrageintervall festlegen. | `IMAP_POLL_SECONDS` |
| **Mailverlauf** | Aus dem Vorgang antworten und Rückantworten im selben Verlauf sammeln. Versand und Empfang müssen eingerichtet sein. | `SMTP_HOST` `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **Quarantäne** | Nicht zuordenbare Nachrichten prüfen oder verwerfen und Aufbewahrung begrenzen. | `WERFT_QUARANTINE_DAYS` |

<a id="section-9"></a>

## Veranstaltungen und Kontakte

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Kontakte** | Personen ohne Konto mit Bild, Organisation, Funktion und Kontaktwegen erfassen. Gleiche E-Mail-Adressen erkennen. | — |
| **Beteiligte** | Personen mit Aufgaben und Terminen verknüpfen und ihre Beteiligung nachschlagen. | — |
| **Offene Rollen** | Noch unbesetzte Rollen zuordnen und Beiträge je Aufgabe, Termin oder Schicht beschreiben. Das erteilt keine Zugriffsrechte. | — |
| **Kontaktsichtbarkeit** | Zugriff auf personenbezogene Angaben und Anmeldungen im Projekt einschränken. | — |
| **Projektort** | Standortdaten pflegen und in Terminen wiederverwenden. | — |
| **Termine** | Veranstaltungen mit Uhrzeit, Ort und Programmpunkten planen oder absagen. | — |
| **Online und hybrid** | Einwahllink und physischen Ort kombinieren und direkt beitreten. | — |
| **Ablaufplan** | Programmpunkte aus Terminen übernehmen und eine minutengenaue Regie mit Hinweisen erstellen. | — |
| **Gästeliste** | Anmeldungen eines Termins verwalten und Gruppen und Menüs zuordnen. | — |
| **Sitzordnung** | Gäste aus der Liste auf Plätze verteilen und die Belegung prüfen. | — |
| **Tischbelegung** | Noch freie Gäste und überbelegte Tische zwischen Gästeliste und Plan erkennen. | — |
| **Raum- und Lageplan** | Tische, Reihen, Stände oder Technik auf einer Zeichenfläche mit optionalem Hintergrund platzieren. | — |
| **Planvorlagen** | Mit runden Tischen, Theaterreihen, Bankett oder Messeständen starten. | — |
| **Planvarianten** | Pläne kopieren, in Vorlagen nutzen, teilen und als PDF ausgeben. | — |
| **Einsätze** | Schichten im Wochenplan mit Ort, Anweisung und Material besetzen. | — |
| **Schichtantworten** | Einsätze bestätigen oder ablehnen und unbesetzte Schichten nachverfolgen. | — |
| **Material und Miete** | Mengen, Lieferanten, Ausgabe und Rückgabe je Termin führen und Listen als CSV oder Excel austauschen. | — |
| **Rücklaufkontrolle** | Ausgegebene und zurückgegebene Mengen zählen und fehlende oder beschädigte Teile erkennen. | — |
| **Dienstleister** | Partner mit Ansprechpartnern, Gewerk, Logo, Vertragslaufzeit und Konditionen zentral verwalten. | — |
| **Ressourcen** | Räume, Fahrzeuge und Technik mit Bestand und Zeitpuffern projektbezogen oder gemeinsam verwalten. | — |
| **Buchungen** | Verfügbarkeiten und Überschneidungen prüfen und bei abgesagten Terminen Buchungen freigeben. | — |

<a id="section-10"></a>

## Steuerung, Zeit und Finanzen

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Ziele** | Messkriterien, Einheiten, Ausgangswerte, Zielwerte, Fristen und Verantwortliche festhalten. | — |
| **Fortschritt** | Messwerte mit Datum erfassen und den Zielstatus begründen. | — |
| **Risiken** | Ursachen, mögliche Ereignisse und Auswirkungen bewerten und Gegenmaßnahmen verfolgen. | — |
| **Statusbericht** | Aufgaben, Meilensteine, Entscheidungen, Risiken, Budget und Termine zum Drucken oder als PDF bündeln. | — |
| **Basisplan** | Termine festhalten und spätere Verschiebungen, Ergänzungen und Ausfälle vergleichen. | — |
| **Budgetpositionen** | Planbeträge nach Kategorien gliedern und Aufgaben zuordnen. | — |
| **Berechnungsbasis** | Festlegen, ob das Projekt mit Netto- oder Bruttobeträgen arbeitet. | — |
| **Zusagen** | Offene Verpflichtungen berücksichtigen und verfügbare Mittel sehen. | — |
| **Ausgaben** | Ist-Kosten mit Belegen erfassen und Abweichungen vom Plan prüfen. | — |
| **Aufgabenkosten** | Kosten und Zeitaufwand auf Budgetpositionen verteilen und Zeitkosten als Ausgabe übernehmen. | — |
| **Stundensätze** | Sätze für die Umrechnung freigegebener Zeiten in Kosten hinterlegen. | — |
| **Timer** | Zeit an einer Aufgabe starten und beim Stoppen als Entwurf speichern. | — |
| **Zeiteinträge** | Dauer, Tätigkeit und Notiz manuell erfassen und Entwürfe gesammelt einreichen. | — |
| **Stundenkontingent** | Monatskontingent und verbrauchte Stunden mit Warnstufen vergleichen. | — |
| **Abrechnung** | Kunde, Kostenstelle und Abrechenbarkeit bei Zeiten festhalten. | — |
| **Nachweise** | Zeiten auswerten, Korrekturen begründen und Berichte freigeben. | — |
| **Projektübergreifende Zeiten** | Zeiten mehrerer Projekte zusammenführen und Leseberechtigungen festlegen. | — |
| **Aufwandsplanung** | Stunden auf Zuständige verteilen oder je Person den vollen Aufwand ansetzen. | — |
| **Verfügbarkeit** | Arbeitsmuster, Abwesenheiten und Kalendereinflüsse berücksichtigen. | — |
| **Auslastung** | In der Arbeitsgruppe aktivieren und Kapazität gegen geplante Arbeit vergleichen. | — |
| **Werktage** | Arbeitskalender, Feiertage und Puffer in die Planung einbeziehen. | — |

<a id="section-11"></a>

## Regeln und Vorlagen für Abläufe

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Anfragen sortieren** | Vorgänge nach Formular, Quelle oder Antwort einem Bereich oder einer Person zuweisen. | — |
| **Erste Reaktion** | An unbearbeitete Anfragen nach einer Zahl von Werktagen erinnern. | — |
| **Fristüberwachung** | An überfällige Freigaben und Entscheidungen erinnern und bei Bedarf eskalieren. | — |
| **Arbeitspaket** | Per Schaltfläche eine Aufgabe mit Checkliste erzeugen. | — |
| **Bereit zur Arbeit** | Nach Abschluss der Vorgänger Status oder Label setzen und auf startbereite Arbeit hinweisen. | — |
| **Entwurf prüfen** | Für eine neue Dateifassung eine passende Prüfaufgabe erstellen. | — |
| **Änderung angefragt** | Bei Änderungswünschen verknüpfte Nacharbeit vorbereiten. | — |
| **Übergabe vorbereiten** | Angaben prüfen, eine Übergabenotiz und eine Folgeaufgabe erzeugen. | — |
| **Vor Stichtag erinnern** | Beteiligte vor einem Meilenstein an offene Vorbereitung erinnern. | — |
| **Helfer einsetzen** | Aus einer Formularmeldung eine Einsatzaufgabe anlegen. | — |
| **Nachbereitung** | Nach einem Meilenstein ein Auswertungspaket mit eigener Frist anlegen. | — |
| **Budget prüfen** | Bei einer Zusage über einem Grenzwert oder Planbetrag eine Prüfung anfordern. | — |
| **Service weitergeben** | Bei ausstehender externer Antwort nachfragen und eine Notiz als Entwurf ablegen. | — |
| **Eigene Regeln** | Auslöser und Bedingungen für Liste, Bereich oder Label mit bis zu drei Aktionen kombinieren. | — |
| **Regelaktionen** | Zuständigkeit, Frist, Label oder Spalte ändern, Hinweise geben oder nächste Schritte anlegen. | — |
| **Regelvorschau** | Auslöser, Bedingungen und Folgen vor dem Aktivieren kontrollieren. | — |
| **Regelprotokoll** | Regeln pausieren, Läufe prüfen und fehlgeschlagene Ausführungen erneut starten. | — |

<a id="section-12"></a>

## Zugriff und externe Zusammenarbeit

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Projektrollen** | Projektleitung, Mitgliedern und Gästen passende Rechte zuordnen. | — |
| **Zugriffsprüfung** | Nachvollziehen, wodurch eine Person einen Inhalt sehen darf und welche Einschränkungen gelten. | — |
| **Gastzugang** | Externe Personen namentlich einladen und nur bestimmte Werkzeuge oder Bereiche öffnen. | — |
| **Persönliche Einladungen** | Einzelne Gäste einladen und Rechte später ändern oder entziehen. | — |
| **Gastansicht** | Einstieg mit wichtigen Unterlagen, nächsten Schritten und anstehenden Prüfungen gestalten. | — |
| **Projektlink** | Zugriff per Link auf Projekt oder Bereiche mit Ansichts-, Kommentar- oder Bearbeitungsrechten einrichten. | — |
| **Einzelfreigabe** | Seiten, Journal, Pläne und Ablaufpläne einzeln zugänglich machen. | — |
| **Freigaberegeln** | Für das Projekt festlegen, wer Links anlegen darf oder das Teilen pausieren. | — |
| **Gemeinsame Gastbearbeitung** | Eine Seite über einen Bearbeitungslink gemeinsam mit namentlich auftretenden Gästen ohne Konto bearbeiten. | — |
| **Dateifreigabe** | Dateien und Ordner extern bereitstellen und Freigaben verwalten. | — |
| **Aufgabenfreigabe** | Bei geteilten Aufgaben sichtbare Eigenschaften und Dateien auswählen. | — |
| **Freigabeumfang** | Personen, Kommentare, Unteraufgaben und Eigenschaften vor dem Teilen in der Vorschau prüfen. | — |
| **Linkschutz** | Laufzeit und Passwort für unterstützte Links festlegen oder Zugriff widerrufen. | — |
| **Gastgestaltung** | Externen Seiten eigenes Erscheinungsbild geben. | — |
| **Kontaktfreigabe** | Für Gäste und Externe festlegen, wer im Chat erreichbar ist. | — |
| **Externe Zugriffe** | Einladungen, Gastkonten, Freigabelinks, Kalender-Abos und Webhooks prüfen und einzeln beenden. | — |
| **Notfallsperre** | Externe Zugriffe eines Projekts mit Vorschau und protokolliertem Grund gemeinsam sperren. | — |
| **Administrativer Notfallzugriff** | Projekte ohne Leitung erkennen und begründeten Zugriff protokollieren. | — |
| **Richtlinien** | Funktionen wie Gäste, öffentliche Links, API, KI und externe Speicher je Arbeitsgruppe begrenzen. | — |

<a id="section-13"></a>

## Integrationen und Schnittstellen

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **API-Zugänge** | Persönliche Tokens für lesenden oder ändernden Zugriff erstellen und widerrufen. | — |
| **MCP** | Agenten über `/mcp` mit einem API-Token verbinden. Der Token begrenzt Lese- und Änderungsrechte. | — |
| **MCP-Lesewerkzeuge** | Projekte und Aufgaben auflisten und öffnen, Inhalte suchen und Mein Tag abrufen. | — |
| **MCP-Schreibwerkzeuge** | Mit Schreibberechtigung Aufgaben erstellen oder ändern, kommentieren und Checklisten ergänzen. | — |
| **Webhooks** | Projekt-Ereignisse an HTTPS-Ziele senden und mit einem Signaturschlüssel prüfen. Private Ziele in Produktion gesperrt lassen. | `WERFT_WEBHOOK_ALLOW_PRIVATE` |
| **Microsoft Teams** | Projektmeldungen über eine in Werft hinterlegte Kanaladresse versenden. | — |
| **Google Chat** | Einen Google-Chat-Bereich über dessen Webhook verbinden. | — |
| **Slack** | Benachrichtigungen an einen Kanal mit eingehendem Webhook senden. | — |
| **Arbeitsgruppenkanal** | Eine gemeinsame Zieladresse für Meldungen mehrerer Projekte festlegen. | — |
| **Jira** | Jira Cloud oder Data Center in der Verwaltung für Lesezugriff verbinden und Vorgänge verknüpfen oder importieren. | — |
| **KaBa-Import** | Übernahme vorab prüfen und auf nicht übertragbare Inhalte achten. | — |
| **Dienstkonten** | Gemeinsame Laufwerkszugänge für Projekte verwalten und den Zugriff begrenzen. | — |

<a id="section-14"></a>

## KI-Assistent und Werkzeuge

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Anbieter und Modelle** | In der Instanzverwaltung einen OpenAI-kompatiblen Dienst, Azure OpenAI oder die Claude-API einrichten und Modelle auswählen. Freigabe der Arbeitsgruppe beachten. | — |
| **Modellzuordnung** | Getrennte Modelle für Assistenz, Lesen, Schreiben, Planung und Hintergrundaufgaben auswählen. | — |
| **Freigabe des Assistenten** | Zugriff auf Chat, Erwähnungen und Journal für ausgewählte Personen festlegen. | — |
| **Assistent im Chat** | Fragen im Assistentenchat stellen oder den Assistenten in unterstützten Unterhaltungen erwähnen. | — |
| **Schreibhilfe** | Markierte Texte überarbeiten und Formulierungen vorschlagen lassen. | — |
| **Zusammenfassungen** | Aufgaben, Notizen und Projektstände zusammenfassen. | — |
| **Aufgabenvorschläge** | Arbeitsschritte vorschlagen oder Aufgaben aus Texten herauslesen und vor der Übernahme prüfen. | — |
| **Dateianalyse** | Unterstützte Dateien als Grundlage für Antworten und Auswertungen nutzen. | — |
| **PDF-Texterkennung** | Vorhandenen Text aus PDF-Dateien auslesen. Ein abweichender Programmpfad erfordert eine eigene Serverkonfiguration. | `WERFT_PDFTOTEXT_BIN` |
| **Projektplanung** | Einen Projektplan aus einer Beschreibung und Material entwerfen. | — |
| **Sitzungsvorbereitung** | Eine Agenda aus dem Projektkontext entwerfen. | — |
| **Protokollentwurf** | Sitzungsinhalte zu einem Protokoll verarbeiten. | — |
| **Berichtsentwurf** | Projektinformationen als Entwurf für einen Statusbericht bündeln. | — |
| **KI-Statusvorschlag** | Aus Fristen, Meilensteinen und offenen Entscheidungen eine Einschätzung entwerfen. | — |
| **KI-Journal** | Aktivitäten zu Journalnotizen und wiederkehrenden Zusammenfassungen verdichten. | — |
| **KI-Formularentwurf** | Fragen und Struktur für ein neues Formular vorschlagen lassen. | — |
| **Formularauswertung** | Eingegangene Antworten zusammenfassen und auswerten. | — |
| **Eingangssortierung** | Anfragen zur weiteren Bearbeitung einordnen lassen. | — |
| **Antwortentwurf** | Eine Antwort anhand ausgewählter Quellen formulieren und vor dem Senden prüfen. | — |

<a id="section-15"></a>

## Administration und Datenschutz

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Kontenverwaltung** | Profile, Mitgliedschaften, E-Mail-Wechsel, Passwortmails und aktive Sitzungen verwalten. | — |
| **Delegation** | Einzelne Verwaltungsrechte wie Kontenpflege und Audit-Einsicht übertragen. | — |
| **OpenID Connect** | Mehrere Anmeldeanbieter mit eigener Beschriftung in der Verwaltung einrichten. | — |
| **SAML** | Firmenanmeldung mit Identitätsanbieter und Signaturzertifikat einrichten. | — |
| **SCIM** | In der Arbeitsgruppe Zugangsdaten erzeugen und Konten automatisiert bereitstellen oder sperren. | — |
| **Datenauskunft** | Eigene personenbezogene Daten exportieren oder eine Auskunft administrativ vorbereiten. | — |
| **Kontolöschung** | Auswirkungen prüfen und ein Konto selbst oder administrativ entfernen. | — |
| **Erscheinungsbild** | Marke, Bilder und Vorlagenangebot für die Instanz anpassen. | — |
| **Branchenvorgaben** | Relevante Branchen für den Vorlagenkatalog einstellen. | — |
| **Aufbewahrung von Anfragen** | Löschfristen für Vorgänge festlegen und fällige Daten bereinigen. | — |
| **Audit-Protokoll** | Aktivitäten prüfen, filtern und exportieren. Die Vorgabe für die Aufbewahrung beträgt 365 Tage. | `WERFT_AUDIT_DAYS` |
| **Versandprotokoll** | Zustellungen und Fehler prüfen und Aufbewahrung und Betreffspeicherung festlegen. Diese beiden Overrides werden im Standard-Stack nicht übergeben. | `WERFT_DELIVERY_DAYS` `WERFT_DELIVERY_SUBJECTS` |
| **Sicherheitsmeldungen** | Warnungen und Empfänger in der Verwaltung festlegen. Erfordert Mailversand. Die beiden Overrides sind im Standard-Stack nicht durchgereicht. | `WERFT_SECURITY_ALERTS` `WERFT_SECURITY_ALERT_TO` |

<a id="section-16"></a>

## Installation und Betrieb

| Funktion | Kurz erklärt | ENV |
| --- | --- | --- |
| **Basisinstallation** | Öffentliche Browser-Adresse, dauerhaftes App-Geheimnis und Datenbankpasswort sind in Compose erforderlich. | `WERFT_URL` `WERFT_SECRET` `DB_PASSWORD` |
| **Docker und Portainer** | Feste Version aus Compose verwenden oder für die neueste stabile Version das Image auf ghcr.io/struexio/werft:latest setzen. | `WERFT_IMAGE` |
| **Ports** | Host-Port ändern, etwa auf 9080. Intern bleibt Port 3000. Die URL enthält den öffentlich sichtbaren Port. | `WERFT_PORT` `WERFT_URL` |
| **Reverse Proxy** | Vertrauenswürdige Proxys, Client-IP-Header und bei Bedarf weitere Ursprünge festlegen. | `WERFT_TRUSTED_PROXIES` `WERFT_CLIENT_IP_HEADER` `WERFT_TRUSTED_ORIGINS` |
| **Datenbank** | PostgreSQL-Datenbank, Benutzer und Verbindungspool pro Prozess konfigurieren. | `DB_DATABASE` `DB_USERNAME` `WERFT_DB_POOL` |
| **Externe Datenbank** | Bei eigener Serverkonfiguration eine Verbindungsadresse oder einzelne Werte und bei Bedarf TLS mit CA-Datei angeben. Der Standard-Stack nutzt den internen PostgreSQL-Dienst. | `DATABASE_URL` `DB_HOST` `DB_PORT` `DB_SSLMODE` `DB_SSL_CA` |
| **Sicherungen** | Datenbank und lokale Dateien beim Start und täglich sichern. Zeit, Zeitzone und lokale Aufbewahrung festlegen. | `BACKUP_TIME` `TZ` `BACKUP_KEEP_DAYS` |
| **Sicherungsstatus** | Separat gemountete Statusdatei eines eigenen Sicherungsjobs auswerten. Der enthaltene Dienst erzeugt sie nicht. | `WERFT_BACKUP_STATUS_FILE` |
| **Betriebsübersicht** | Dienstzustand, Speicher, Grenzwerte und Postfachabruf kontrollieren. | — |
| **Upload-Grenzen** | Wirksame Größenlimits für Anhänge, Formulare, Bilder, Importe und Mail prüfen. | — |
| **Aufbewahrungsvorschau** | Auswirkungen kürzerer Aufbewahrungsfristen vorab prüfen. | — |
| **Prometheus** | Zugriff auf /metrics in der Verwaltung oder mit einem festen Bearer-Token einrichten. | `WERFT_METRICS_TOKEN` |
| **Bereitschaft** | Über /api/health/ready die Version und Bereitschaft prüfen. Beim Herunterfahren Zeit zur Umleitung geben. | `WERFT_SHUTDOWN_DRAIN_SECONDS` |
| **Eigenbetrieb ohne Image** | Datenpfad, öffentliche Dateien, Versionsanzeige und Laufzeitumgebung setzen. Das offizielle Image setzt diese Werte selbst. | `WERFT_DATA_DIR` `WERFT_PUBLIC_DIR` `WERFT_VERSION` `NODE_ENV` |
