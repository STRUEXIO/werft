/**
 * Template pack 13 (ADR 0365): ongoing marketing of one's own organisation – a newsletter run all year, social media in
 * house, the yearly marketing plan and a paid advertising campaign. Where the existing templates cover one issue, one
 * campaign or a client (T28, T26, T83), these cover the routine. Sending, posting and ad buying happen in the
 * respective tools; Werft plans, decides and keeps the figures. No people, no account data.
 */

const d = (anchor: string) => (offset: number) => ({ anchor, offset, unit: 'days' as const });
const weekly = { unit: 'week', interval: 1, basis: 'done' } as const;
const monthly = { unit: 'month', interval: 1, basis: 'done' } as const;
const quarterly = { unit: 'month', interval: 3, basis: 'done' } as const;

const PRIVACY = { key: 'datenschutz', label: 'Ich habe die Datenschutzhinweise gelesen', kind: 'check', required: true } as const;

export const PAKET_13: unknown[] = [
  /* ====================================================================== T127 Newsletter all year */
  {
    key: 'T127',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Newsletter dauerhaft betreiben',
    category: 'communication',
    industries: [],
    summary: 'Fester Rhythmus übers Jahr: Themenvorrat, jede Ausgabe als Baustein mit eigenem Versandtag, Abonnenten gewinnen, Liste pflegen und Kennzahlen je Ausgabe.',
    forWhom: 'Unternehmen, Vereine und Verbände mit regelmäßigem Newsletter',
    result: 'Der Newsletter erscheint verlässlich, die Liste wächst, und ihr wisst, was gelesen wird',
    keywords: ['newsletter', 'mailing', 'e-mail-marketing', 'redaktionsplan', 'versand', 'abonnenten', 'öffnungsrate', 'klickrate', 'rundbrief', 'jahresplanung', 'marketing'],
    purpose: 'Einen Newsletter dauerhaft planen, verschicken und verbessern.',
    dataNotice: 'Keine Empfängerlisten in Werft – die liegen im Versandwerkzeug.',
    tools: ['overview', 'docs', 'files', 'intake', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Redaktionsteam: alle Mitglieder planen und schreiben mit.',
    firstStep: 'Lege in der Notiz „Unser Newsletter“ Rhythmus und Zielgruppe fest und trage den Versandtag der ersten Ausgabe ein.',
    flow: ['Themen sammeln', 'Ausgabe planen', 'Schreiben', 'Testen', 'Versenden', 'Auswerten'],
    roles: [
      { key: 'redaktion', name: 'Redaktion', hint: 'plant und schreibt die Ausgaben' },
      { key: 'freigabe', name: 'Freigabe', hint: 'liest gegen und gibt frei' },
    ],
    anchors: [{ key: 'erste', name: 'Versand der ersten Ausgabe' }],
    statuses: [
      { name: 'Idee', category: 'open' },
      { name: 'Eingeplant', category: 'active' },
      { name: 'Geschrieben', category: 'active' },
      { name: 'Erledigt', category: 'done' },
    ],
    labels: [
      { key: 'evergreen', name: 'Zeitlos', color: 'green' },
      { key: 'termin', name: 'An Termin gebunden', color: 'amber' },
    ],
    fields: [
      {
        key: 'rubrik',
        name: 'Rubrik',
        kind: 'select',
        options: [
          { id: 'neues', name: 'Neuigkeiten', color: 'blue' },
          { id: 'wissen', name: 'Wissen und Tipps', color: 'green' },
          { id: 'einblick', name: 'Einblick', color: 'violet' },
          { id: 'termine', name: 'Termine', color: 'amber' },
          { id: 'angebot', name: 'Angebot', color: 'orange' },
        ],
      },
      { key: 'oeffnung', name: 'Öffnungsrate (%)', kind: 'number' },
      { key: 'klicks', name: 'Klickrate (%)', kind: 'number' },
      { key: 'abmeldungen', name: 'Abmeldungen', kind: 'number' },
    ],
    views: [
      { key: 'v-vorrat', name: 'Themenvorrat', filters: { done: false } },
      { key: 'v-zeitlos', name: 'Zeitlose Themen', filters: { label: 'evergreen', done: false } },
      { key: 'v-wissen', name: 'Wissen und Tipps', filters: { field: 'rubrik:wissen' } },
    ],
    lists: [
      { key: 'themen', name: 'Themenvorrat' },
      { key: 'ausgaben', name: 'Ausgaben' },
      { key: 'pflege', name: 'Liste und Auswertung' },
    ],
    folders: [
      { key: 'bilder', name: 'Bilder' },
      { key: 'berichte', name: 'Auswertungen' },
    ],
    tasks: [
      { key: 'thema', title: 'Thema: kurz beschreiben (Beispiel, gleich überschreiben)', list: 'themen', role: 'redaktion', labels: ['evergreen'], fields: { rubrik: 'wissen' }, description: 'Jedes Thema als Karte im Themenvorrat. Beim Planen einer Ausgabe die passenden Themen mit der Ausgabe verknüpfen und auf „Eingeplant“ setzen.' },
      { key: 'sammeln', title: 'Themen sammeln: Neuigkeiten, Fragen von Kunden, Termine', list: 'themen', role: 'redaktion', repeat: monthly },
      { key: 'e-planen', title: 'Erste Ausgabe: Themen auswählen und Aufbau festlegen', list: 'ausgaben', role: 'redaktion', due: d('erste')(-14) },
      { key: 'e-schreiben', title: 'Erste Ausgabe: Texte schreiben, Bilder auswählen', list: 'ausgaben', role: 'redaktion', dependsOn: ['e-planen'], due: d('erste')(-5) },
      { key: 'e-test', title: 'Erste Ausgabe: Testversand an Handy und Rechner, Links prüfen', list: 'ausgaben', role: 'redaktion', dependsOn: ['e-schreiben'], due: d('erste')(-2), checklist: ['Betreff und Vorschautext', 'Alle Links', 'Darstellung am Handy', 'Abmeldelink und Impressum'] },
      { key: 'e-freigabe', title: 'Erste Ausgabe freigeben', list: 'ausgaben', role: 'freigabe', dependsOn: ['e-test'], due: d('erste')(-1) },
      { key: 'e-versand', title: 'Erste Ausgabe versenden', list: 'ausgaben', role: 'redaktion', milestone: true, dependsOn: ['e-freigabe'], due: d('erste')(0) },
      { key: 'e-auswerten', title: 'Erste Ausgabe auswerten: Öffnungen, Klicks, Abmeldungen eintragen', list: 'ausgaben', role: 'redaktion', dependsOn: ['e-versand'], due: d('erste')(7) },
      { key: 'anmeldung', title: 'Anmeldung zum Newsletter überall verlinken: Website, Signatur, Veranstaltungen', list: 'pflege', role: 'redaktion' },
      { key: 'liste', title: 'Empfängerliste pflegen: Rückläufer und Inaktive', list: 'pflege', role: 'redaktion', repeat: quarterly, checklist: ['Unzustellbare Adressen entfernen', 'Lange Inaktive einmal fragen, ob sie bleiben wollen', 'Doppelte Einträge bereinigen'] },
      { key: 'quartal', title: 'Quartalsblick: welche Themen wirken, was ändern wir?', list: 'pflege', role: 'redaktion', repeat: quarterly },
    ],
    pages: [
      {
        key: 'konzept',
        title: 'Unser Newsletter',
        body: '# Unser Newsletter\n\n## Für wen?\n\n## Was haben die Leser davon?\n\n## Rhythmus\n- Monatlich / alle zwei Wochen / quartalsweise\n- Versandtag und Uhrzeit\n\n## Fester Aufbau\n- Einstieg\n- Hauptthema\n- Kurz notiert\n- Termine\n- Abschluss mit einer Handlung (Anmelden, Antworten, Lesen)\n\n## Versandwerkzeug\n- Welches? Wer hat Zugang? (Zugangsdaten nicht hier)',
      },
      {
        key: 'checkliste',
        title: 'Checkliste vor dem Versand',
        body: '# Checkliste vor dem Versand\n\n[ ] Betreff unter 50 Zeichen, Vorschautext gesetzt\n[ ] Alle Links funktionieren\n[ ] Bilder mit Alternativtext\n[ ] Darstellung am Handy geprüft\n[ ] Abmeldelink und Impressum vorhanden\n[ ] Nur an Empfänger mit bestätigter Anmeldung (Double-Opt-in)\n[ ] Testversand gelesen',
      },
      {
        key: 'kennzahlen',
        title: 'Kennzahlen lesen',
        body: '# Kennzahlen lesen\n\n- **Öffnungsrate:** durch Datenschutzfunktionen der Mailprogramme nur ein grober Hinweis – Entwicklung beobachten, nicht einzelne Werte.\n- **Klickrate:** der verlässlichere Wert – welche Themen werden angeklickt?\n- **Abmeldungen:** Ausreißer nach einer Ausgabe? Thema oder Häufigkeit prüfen.\n\nWerte je Ausgabe in die Felder der Versandaufgabe eintragen – die Tabelle zeigt dann den Verlauf.',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'checkliste' }, to: { kind: 'task', key: 'e-test' }, origin: true },
      { from: { kind: 'page', key: 'kennzahlen' }, to: { kind: 'task', key: 'e-auswerten' }, origin: true },
      { from: { kind: 'task', key: 'e-schreiben' }, to: { kind: 'folder', key: 'bilder' } },
    ],
    forms: [
      {
        key: 'thema-form',
        title: 'Themenvorschlag für den Newsletter',
        intro: 'Du hast ein Thema, eine Neuigkeit oder einen Termin für den Newsletter? Schick es uns.',
        confirm: 'Danke! Die Redaktion schaut sich deinen Vorschlag an.',
        fields: [
          { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
          { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: false, role: 'email' },
          { key: 'thema', label: 'Thema', kind: 'text', required: true, role: 'subject' },
          { key: 'beschreibung', label: 'Worum geht es?', kind: 'long', required: true },
          { key: 'bis', label: 'Bis wann muss es erscheinen?', kind: 'date', required: false },
          PRIVACY,
        ],
      },
    ],
    rules: [
      { key: 'vorschlag', recipe: 'A09', name: 'Themenvorschlag in den Themenvorrat', form: 'thema-form', list: 'themen', params: { title: 'Thema: {subject}', checklist: ['Passt es zur Zielgruppe?', 'Für eine Ausgabe einplanen oder absagen'], assignTo: { kind: 'role', roleKey: 'redaktion' }, dueInWorkdays: 5 } },
      { key: 'erinnern', recipe: 'A08', name: 'Vor dem Versand an offene Schritte erinnern', params: { anchor: 'anchor:erste', workdays: 3 } },
    ],
    goals: [
      { key: 'abonnenten', title: 'Abonnenten', criterion: 'Bestätigte Empfänger laut Versandwerkzeug', unit: 'Abonnenten' },
      { key: 'klickrate', title: 'Klickrate im Schnitt', criterion: 'Durchschnitt der letzten drei Ausgaben', unit: '%' },
    ],
    pins: [
      { kind: 'page', key: 'konzept' },
      { kind: 'page', key: 'checkliste' },
    ],
    modules: [
      {
        key: 'ausgabe',
        name: 'Nächste Ausgabe',
        summary: 'Eine weitere Ausgabe mit eigenem Versandtag: planen, schreiben, testen, freigeben, versenden, auswerten.',
        repeatable: true,
        unit: 'Ausgabe',
        instanceAnchors: [{ key: 'versand', name: 'Versandtag' }],
        tools: [],
        tasks: [
          { key: 'a-planen', title: 'Themen auswählen und Aufbau festlegen', list: 'ausgaben', role: 'redaktion', due: d('versand')(-14) },
          { key: 'a-schreiben', title: 'Texte schreiben, Bilder auswählen', list: 'ausgaben', role: 'redaktion', dependsOn: ['a-planen'], due: d('versand')(-5) },
          { key: 'a-test', title: 'Testversand und Links prüfen', list: 'ausgaben', role: 'redaktion', dependsOn: ['a-schreiben'], due: d('versand')(-2) },
          { key: 'a-freigabe', title: 'Ausgabe freigeben', list: 'ausgaben', role: 'freigabe', dependsOn: ['a-test'], due: d('versand')(-1) },
          { key: 'a-versand', title: 'Ausgabe versenden', list: 'ausgaben', role: 'redaktion', milestone: true, dependsOn: ['a-freigabe'], due: d('versand')(0) },
          { key: 'a-auswerten', title: 'Kennzahlen der Ausgabe eintragen', list: 'ausgaben', role: 'redaktion', dependsOn: ['a-versand'], due: d('versand')(7) },
        ],
      },
    ],
    capabilities: [
      { key: 'forms', state: 'available', note: 'Themenvorschläge aus dem Team oder von Mitgliedern als Formular – landen im Themenvorrat.' },
      { key: 'goals', state: 'available', note: 'Abonnenten und Klickrate als Ziele mit Verlauf.' },
    ],
    manual: [
      'Versendet wird im Newsletter-Werkzeug (z. B. ein Versanddienst mit Double-Opt-in); Werft plant und hält die Kennzahlen fest.',
      'Jede weitere Ausgabe: unter „Projektplan verwalten …“ den Baustein „Nächste Ausgabe“ mit ihrem Versandtag ergänzen.',
      'Für eine einzelne, besondere Ausgabe gibt es die Vorlage „Newsletter-Ausgabe“.',
    ],
    acceptance: 'Jede Ausgabe erscheint am geplanten Tag, und ihre Kennzahlen sind eine Woche später eingetragen.',
  },

  /* ====================================================================== T128 Social media in house */
  {
    key: 'T128',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Social Media im eigenen Haus',
    category: 'communication',
    industries: [],
    summary: 'Eigene Kanäle dauerhaft betreuen: Themen-Säulen, Wochenplanung, Beiträge von der Idee bis zur Veröffentlichung, Community-Pflege und Monatsauswertung je Kanal.',
    forWhom: 'Unternehmen, Vereine und Einrichtungen, die ihre Kanäle selbst betreuen',
    result: 'Regelmäßige Beiträge ohne Hektik und ein klares Bild, was auf welchem Kanal wirkt',
    keywords: ['social media', 'instagram', 'linkedin', 'facebook', 'tiktok', 'youtube', 'beiträge', 'posts', 'redaktionsplan', 'community', 'content', 'marketing', 'reichweite'],
    purpose: 'Eigene Social-Media-Kanäle verlässlich planen, bespielen und auswerten.',
    tools: ['overview', 'docs', 'files', 'events', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Team: alle können Ideen beitragen; veröffentlicht wird nach der Notiz „Spielregeln“.',
    firstStep: 'Lege in der Notiz „Unsere Kanäle“ fest, wo ihr wie oft postet, und sammle zehn Ideen als Karten.',
    flow: ['Idee', 'Planen', 'Erstellen', 'Freigeben', 'Veröffentlichen', 'Auswerten'],
    roles: [
      { key: 'social', name: 'Social Media', hint: 'plant, erstellt und veröffentlicht' },
      { key: 'freigabe', name: 'Freigabe', hint: 'schaut bei heiklen Beiträgen drauf' },
    ],
    statuses: [
      { name: 'Idee', category: 'open' },
      { name: 'In Arbeit', category: 'active' },
      { name: 'Zur Freigabe', category: 'active' },
      { name: 'Eingeplant', category: 'active' },
      { name: 'Veröffentlicht', category: 'done' },
    ],
    labels: [
      { key: 'video', name: 'Video', color: 'violet' },
      { key: 'serie', name: 'Serie', color: 'blue' },
      { key: 'heikel', name: 'Heikel – Freigabe', color: 'red' },
    ],
    fields: [
      {
        key: 'kanal',
        name: 'Kanal',
        kind: 'select',
        options: [
          { id: 'instagram', name: 'Instagram', color: 'pink' },
          { id: 'linkedin', name: 'LinkedIn', color: 'blue' },
          { id: 'facebook', name: 'Facebook', color: 'violet' },
          { id: 'tiktok', name: 'TikTok', color: 'gray' },
          { id: 'youtube', name: 'YouTube', color: 'red' },
          { id: 'mehrere', name: 'Mehrere', color: 'teal' },
        ],
      },
      {
        key: 'saeule',
        name: 'Themen-Säule',
        kind: 'select',
        options: [
          { id: 'wissen', name: 'Wissen teilen', color: 'green' },
          { id: 'menschen', name: 'Menschen und Einblicke', color: 'violet' },
          { id: 'angebot', name: 'Angebot und Termine', color: 'orange' },
          { id: 'gemeinschaft', name: 'Gemeinschaft', color: 'teal' },
        ],
      },
      { key: 'reichweite', name: 'Reichweite', kind: 'number' },
      { key: 'interaktionen', name: 'Interaktionen', kind: 'number' },
    ],
    views: [
      { key: 'v-instagram', name: 'Instagram', filters: { field: 'kanal:instagram' } },
      { key: 'v-linkedin', name: 'LinkedIn', filters: { field: 'kanal:linkedin' } },
      { key: 'v-freigabe', name: 'Zur Freigabe', filters: { label: 'heikel', done: false } },
      { key: 'v-wissen', name: 'Säule Wissen', filters: { field: 'saeule:wissen' } },
    ],
    lists: [
      { key: 'beitraege', name: 'Beiträge', sections: [{ key: 'diese-woche', name: 'Diese Woche' }, { key: 'naechste', name: 'Nächste Woche' }, { key: 'vorrat', name: 'Ideenvorrat' }] },
      { key: 'routine', name: 'Routine' },
    ],
    folders: [
      { key: 'bilder', name: 'Bilder und Videos' },
      { key: 'vorlagen', name: 'Gestaltungsvorlagen' },
    ],
    tasks: [
      { key: 'beispiel', title: 'Beitrag: Thema (Beispiel, gleich überschreiben)', list: 'beitraege', section: 'vorrat', role: 'social', fields: { kanal: 'instagram', saeule: 'wissen' }, description: 'Eine Karte je Beitrag. Kanal und Säule setzen, Text als Beschreibung, Bild anheften, Fälligkeit = Veröffentlichungstag. Nach einer Woche Reichweite und Interaktionen eintragen.' },
      { key: 'kanaele', title: 'Kanäle, Rhythmus und Zielgruppe festlegen', list: 'routine', role: 'social', milestone: true },
      { key: 'vorlagen-t', title: 'Gestaltungsvorlagen für wiederkehrende Formate anlegen', list: 'routine', role: 'social', dependsOn: ['kanaele'] },
      { key: 'wochenplan', title: 'Woche planen: Beiträge aus dem Vorrat in „Nächste Woche“ ziehen', list: 'routine', role: 'social', repeat: weekly },
      { key: 'community', title: 'Kommentare und Nachrichten beantworten', list: 'routine', role: 'social', repeat: { unit: 'workday', interval: 1, basis: 'done' } },
      { key: 'monat', title: 'Monatsauswertung je Kanal: was hat gewirkt?', list: 'routine', role: 'social', repeat: monthly, checklist: ['Reichweite und Interaktionen je Beitrag eingetragen', 'Drei stärkste und drei schwächste Beiträge', 'Säulen ausgewogen?', 'Was machen wir nächsten Monat anders?'] },
    ],
    pages: [
      {
        key: 'kanaele-n',
        title: 'Unsere Kanäle',
        body: '# Unsere Kanäle\n\n| Kanal | Für wen | Wie oft | Formate |\n\n## Themen-Säulen\n- Wissen teilen\n- Menschen und Einblicke\n- Angebot und Termine\n- Gemeinschaft\n\nFaustregel: höchstens jeder vierte Beitrag wirbt direkt.',
      },
      {
        key: 'spielregeln',
        title: 'Spielregeln',
        body: '# Spielregeln\n\n## Tonalität\n- Du oder Sie?\n- Wie klingen wir?\n\n## Freigabe nötig bei\n- Aussagen zu Preisen, Personal, Kritik\n- Fotos mit erkennbaren Personen (Einwilligung vorhanden?)\n\n## Bei Kritik und Shitstorm\n[ ] Ruhig bleiben, nicht löschen (außer Beleidigung)\n[ ] Freigabe informieren\n[ ] Antwort abstimmen\n\n## Rechtliches prüfen\n[ ] Impressum im Profil\n[ ] Bildrechte und Musik\n[ ] Werbung als solche kennzeichnen',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'kanaele-n' }, to: { kind: 'task', key: 'kanaele' }, origin: true },
      { from: { kind: 'task', key: 'vorlagen-t' }, to: { kind: 'folder', key: 'vorlagen' } },
    ],
    goals: [
      { key: 'regelmaessig', title: 'Beiträge pro Woche', criterion: 'Veröffentlichte Beiträge im Schnitt', unit: 'Beiträge' },
      { key: 'interaktion', title: 'Interaktionen im Monat', criterion: 'Summe über alle Kanäle', unit: 'Interaktionen' },
    ],
    pins: [
      { kind: 'page', key: 'kanaele-n' },
      { kind: 'page', key: 'spielregeln' },
    ],
    modules: [
      {
        key: 'freigabe',
        name: 'Freigabe vor dem Veröffentlichen',
        summary: 'Beiträge mit dem Label „Heikel“ gehen vor dem Veröffentlichen über eine Freigabe.',
        defaultOn: false,
        tools: ['approvals'],
        approvalSteps: [{ name: 'Freigabe', mode: 'any', roles: ['freigabe'] }],
      },
    ],
    capabilities: [{ key: 'goals', state: 'available', note: 'Beiträge pro Woche und Interaktionen als Ziele.' }],
    manual: [
      'Veröffentlicht wird in den Netzwerken bzw. einem Planungswerkzeug dafür; Werft plant und hält die Zahlen fest.',
      'Wer Social Media für Kunden betreut, nimmt „Social-Media-Betreuung“.',
    ],
    acceptance: 'Jede Woche ist geplant, bevor sie beginnt; einmal im Monat ist je Kanal ausgewertet.',
  },

  /* ====================================================================== T129 Marketing plan */
  {
    key: 'T129',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Marketing-Jahresplan',
    category: 'steering',
    industries: [],
    summary: 'Ziele, Zielgruppen und Botschaft, Budget je Kanal, Quartalsschwerpunkte und Aktionskalender – mit Quartalsrückblick und Jahresauswertung.',
    forWhom: 'Marketingverantwortliche in kleinen und mittleren Organisationen',
    result: 'Ein Plan, nach dem das Jahr läuft – und am Ende das Wissen, welches Geld wofür gewirkt hat',
    keywords: ['marketing', 'marketingplan', 'jahresplanung', 'budget', 'kanäle', 'zielgruppe', 'positionierung', 'aktionskalender', 'strategie', 'werbung', 'kommunikation'],
    purpose: 'Das Marketing eines Jahres planen, steuern und auswerten.',
    tools: ['overview', 'docs', 'files', 'events', 'budget', 'goals'],
    home: 'overview',
    rights: 'R1',
    rightsText: 'Marketingteam mit Leitung: alle sehen Plan und Budget.',
    firstStep: 'Fülle die Notiz „Wofür, für wen, mit welcher Botschaft“ aus und trage den Jahresbeginn als Stichtag ein.',
    flow: ['Rückblick', 'Ziele', 'Zielgruppen und Botschaft', 'Kanäle und Budget', 'Quartale', 'Auswerten'],
    roles: [
      { key: 'marketing', name: 'Marketing' },
      { key: 'leitung', name: 'Leitung', hint: 'gibt Ziele und Budget frei' },
    ],
    anchors: [{ key: 'jahr', name: 'Jahresbeginn' }],
    labels: [
      { key: 'q1', name: 'Q1', color: 'blue' },
      { key: 'q2', name: 'Q2', color: 'green' },
      { key: 'q3', name: 'Q3', color: 'amber' },
      { key: 'q4', name: 'Q4', color: 'orange' },
    ],
    fields: [
      {
        key: 'kanal',
        name: 'Kanal',
        kind: 'select',
        options: [
          { id: 'website', name: 'Website und Suche', color: 'blue' },
          { id: 'social', name: 'Social Media', color: 'pink' },
          { id: 'newsletter', name: 'Newsletter', color: 'teal' },
          { id: 'anzeigen', name: 'Anzeigen', color: 'orange' },
          { id: 'veranstaltungen', name: 'Veranstaltungen', color: 'violet' },
          { id: 'presse', name: 'Presse', color: 'gray' },
          { id: 'print', name: 'Print', color: 'amber' },
        ],
      },
    ],
    views: [
      { key: 'v-q1', name: 'Q1', filters: { label: 'q1' } },
      { key: 'v-q2', name: 'Q2', filters: { label: 'q2' } },
      { key: 'v-q3', name: 'Q3', filters: { label: 'q3' } },
      { key: 'v-q4', name: 'Q4', filters: { label: 'q4' } },
      { key: 'v-anzeigen', name: 'Anzeigen', filters: { field: 'kanal:anzeigen' } },
    ],
    lists: [
      { key: 'planung', name: 'Planung' },
      { key: 'massnahmen', name: 'Maßnahmen' },
    ],
    folders: [
      { key: 'zahlen', name: 'Zahlen und Berichte' },
      { key: 'marke', name: 'Marke und Gestaltung' },
    ],
    tasks: [
      { key: 'rueckblick', title: 'Vorjahr auswerten: Zahlen, Maßnahmen, was hat gewirkt', list: 'planung', role: 'marketing', due: d('jahr')(-45) },
      { key: 'ziele-t', title: 'Ziele fürs Jahr festlegen – messbar', list: 'planung', role: 'leitung', dependsOn: ['rueckblick'], due: d('jahr')(-30), milestone: true },
      { key: 'botschaft', title: 'Zielgruppen und Kernbotschaft schärfen', list: 'planung', role: 'marketing', dependsOn: ['ziele-t'], due: d('jahr')(-21) },
      { key: 'budget-t', title: 'Budget auf Kanäle verteilen und freigeben lassen', list: 'planung', role: 'leitung', dependsOn: ['botschaft'], due: d('jahr')(-14), milestone: true },
      { key: 'kalender', title: 'Aktionskalender: Anlässe, Saison, Messen, Jubiläen eintragen', list: 'planung', role: 'marketing', dependsOn: ['botschaft'], due: d('jahr')(-7) },
      { key: 'massnahme', title: 'Maßnahme: kurz beschreiben (Beispiel, gleich überschreiben)', list: 'massnahmen', role: 'marketing', labels: ['q1'], fields: { kanal: 'social' }, description: 'Eine Karte je Maßnahme. Quartal als Label, Kanal als Feld, Fälligkeit = Start. Kosten unter Budget erfassen, Ergebnis als Kommentar.' },
      { key: 'quartal', title: 'Quartalsrückblick: Ziele, Budget, Maßnahmen nachsteuern', list: 'planung', role: 'marketing', repeat: quarterly, onDate: { months: [3, 6, 9, 12], day: 25 } },
      { key: 'monatszahlen', title: 'Monatszahlen in die Ziele eintragen', list: 'planung', role: 'marketing', repeat: monthly },
    ],
    pages: [
      {
        key: 'grundlage',
        title: 'Wofür, für wen, mit welcher Botschaft',
        body: '# Wofür, für wen, mit welcher Botschaft\n\n## Ziele des Jahres\n- Was soll am Jahresende messbar anders sein?\n\n## Zielgruppen\n- Wer? Was ist ihnen wichtig? Wo sind sie unterwegs?\n\n## Kernbotschaft\n- In einem Satz: Warum wir?\n\n## Was wir bewusst nicht machen',
      },
      {
        key: 'jahresplan',
        title: 'Jahresplan auf einen Blick',
        body: '# Jahresplan auf einen Blick\n\n## Q1 – Schwerpunkt\n## Q2 – Schwerpunkt\n## Q3 – Schwerpunkt\n## Q4 – Schwerpunkt\n\n## Feste Anlässe\n- Messen und Veranstaltungen\n- Saisonzeiten\n- Jubiläen und Termine\n\n## Laufend\n- Newsletter (Vorlage „Newsletter dauerhaft betreiben“)\n- Social Media (Vorlage „Social Media im eigenen Haus“)',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'grundlage' }, to: { kind: 'task', key: 'ziele-t' }, origin: true },
      { from: { kind: 'page', key: 'jahresplan' }, to: { kind: 'task', key: 'kalender' }, origin: true },
      { from: { kind: 'task', key: 'rueckblick' }, to: { kind: 'folder', key: 'zahlen' } },
    ],
    budget: [
      { key: 'b-website', title: 'Website und Suche', category: 'Kanäle' },
      { key: 'b-social', title: 'Social Media', category: 'Kanäle' },
      { key: 'b-anzeigen', title: 'Anzeigen', category: 'Kanäle' },
      { key: 'b-veranstaltungen', title: 'Veranstaltungen und Messen', category: 'Kanäle' },
      { key: 'b-print', title: 'Druck und Werbemittel', category: 'Kanäle' },
      { key: 'b-agentur', title: 'Agentur und Freie', category: 'Dienstleister' },
      { key: 'b-werkzeuge', title: 'Werkzeuge und Lizenzen', category: 'Dienstleister' },
    ],
    goals: [
      { key: 'anfragen', title: 'Anfragen über Marketing', criterion: 'Anfragen je Monat aus Website, Formularen und Kampagnen', unit: 'Anfragen' },
      { key: 'bekanntheit', title: 'Reichweite', criterion: 'Besuche der Website je Monat', unit: 'Besuche' },
    ],
    pins: [
      { kind: 'page', key: 'grundlage' },
      { kind: 'page', key: 'jahresplan' },
    ],
    capabilities: [
      { key: 'budget', state: 'available', note: 'Budget je Kanal ohne Beträge – geplant und verbucht wird im Projekt.' },
      { key: 'goals', state: 'available', note: 'Anfragen und Reichweite als Ziele mit Monatswerten.' },
    ],
    manual: [
      'Zahlen aus Website-Statistik und Werbekonten tragt ihr von Hand in die Ziele ein.',
      'Größere Vorhaben als eigenes Projekt anlegen, z. B. „Werbekampagne“, „Kommunikationskampagne“ oder „Messeauftritt“.',
    ],
    acceptance: 'Ziele und Budget sind vor Jahresbeginn freigegeben; jedes Quartal ist rückblickend nachgesteuert.',
  },

  /* ====================================================================== T130 Paid advertising campaign */
  {
    key: 'T130',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Werbekampagne mit Anzeigen',
    category: 'communication',
    industries: ['agency'],
    summary: 'Bezahlte Anzeigen in Suche oder sozialen Netzwerken: Ziel und Zielgruppe, Budget, Motive und Varianten, Freigabe, Start, wöchentliches Nachsteuern und Auswertung.',
    forWhom: 'Marketingteams und Agenturen, die Online-Anzeigen schalten',
    result: 'Eine Kampagne mit klarem Ziel, kontrolliertem Budget und dem Wissen, welche Variante gewirkt hat',
    keywords: ['werbung', 'anzeigen', 'kampagne', 'ads', 'suchmaschinenwerbung', 'social ads', 'budget', 'zielgruppe', 'motive', 'a/b-test', 'performance', 'marketing', 'leads'],
    purpose: 'Eine Anzeigenkampagne planen, schalten, steuern und auswerten.',
    dataNotice: 'Keine Zugangsdaten der Werbekonten in Werft.',
    tools: ['overview', 'docs', 'files', 'approvals', 'budget', 'goals'],
    home: 'tasks',
    rights: 'R2',
    rightsText: 'Team mit internem Bereich: Budget und Kosten im Bereich „Intern“.',
    firstStep: 'Trage Start und Ende als Stichtage ein und fülle das Briefing aus.',
    flow: ['Briefing', 'Zielgruppe', 'Motive', 'Freigabe', 'Laufzeit', 'Auswertung'],
    roles: [
      { key: 'kampagne', name: 'Kampagnenleitung' },
      { key: 'gestaltung', name: 'Gestaltung und Text' },
      { key: 'freigabe', name: 'Freigabe', hint: 'gibt Motive und Budget frei' },
    ],
    anchors: [
      { key: 'start', name: 'Kampagnenstart' },
      { key: 'ende', name: 'Kampagnenende' },
    ],
    labels: [
      { key: 'gewinner', name: 'Beste Variante', color: 'green' },
      { key: 'pausiert', name: 'Pausiert', color: 'gray' },
    ],
    fields: [
      {
        key: 'plattform',
        name: 'Plattform',
        kind: 'select',
        options: [
          { id: 'suche', name: 'Suchmaschine', color: 'blue' },
          { id: 'meta', name: 'Facebook und Instagram', color: 'violet' },
          { id: 'linkedin', name: 'LinkedIn', color: 'teal' },
          { id: 'youtube', name: 'YouTube', color: 'red' },
          { id: 'andere', name: 'Andere', color: 'gray' },
        ],
      },
      { key: 'variante', name: 'Variante', kind: 'text' },
      { key: 'kosten', name: 'Kosten bisher', kind: 'number' },
      { key: 'ergebnisse', name: 'Ergebnisse (Klicks, Anfragen)', kind: 'number' },
    ],
    views: [
      { key: 'v-gewinner', name: 'Beste Varianten', filters: { label: 'gewinner' } },
      { key: 'v-suche', name: 'Suchmaschine', filters: { field: 'plattform:suche' } },
      { key: 'v-meta', name: 'Facebook und Instagram', filters: { field: 'plattform:meta' } },
    ],
    areas: [{ key: 'intern', name: 'Intern', visibility: 'team' }],
    lists: [
      { key: 'vorbereitung', name: 'Vorbereitung' },
      { key: 'motive', name: 'Motive und Varianten' },
      { key: 'laufzeit', name: 'Laufzeit' },
    ],
    folders: [
      { key: 'motive-f', name: 'Motive' },
      { key: 'berichte', name: 'Berichte', area: 'intern' },
    ],
    tasks: [
      { key: 'briefing-t', title: 'Briefing: Ziel, Zielgruppe, Angebot, Zielseite', list: 'vorbereitung', role: 'kampagne', due: d('start')(-21), milestone: true },
      { key: 'zielseite', title: 'Zielseite prüfen: Ladezeit, Formular, Messung', list: 'vorbereitung', role: 'kampagne', dependsOn: ['briefing-t'], due: d('start')(-10), checklist: ['Lädt schnell am Handy', 'Formular oder Kontaktweg funktioniert', 'Messung der Anfragen eingerichtet', 'Einwilligung für Messung (Cookie-Hinweis) beachtet'] },
      { key: 'budget-t', title: 'Budget und Tageslimit festlegen', list: 'vorbereitung', role: 'kampagne', dependsOn: ['briefing-t'], due: d('start')(-14) },
      { key: 'motive-t', title: 'Motive und Texte in zwei bis drei Varianten erstellen', list: 'motive', role: 'gestaltung', dependsOn: ['briefing-t'], due: d('start')(-7) },
      { key: 'variante-a', title: 'Variante A (Beispiel: Nutzen im Vordergrund)', list: 'motive', role: 'gestaltung', fields: { variante: 'A', plattform: 'meta' }, dependsOn: ['briefing-t'], due: d('start')(-7) },
      { key: 'variante-b', title: 'Variante B (Beispiel: Frage oder Problem im Vordergrund)', list: 'motive', role: 'gestaltung', fields: { variante: 'B', plattform: 'meta' }, dependsOn: ['briefing-t'], due: d('start')(-7) },
      { key: 'freigeben', title: 'Motive, Texte und Budget freigeben', list: 'motive', role: 'freigabe', dependsOn: ['motive-t', 'budget-t'], due: d('start')(-3) },
      { key: 'einrichten', title: 'Kampagne im Werbekonto einrichten und prüfen', list: 'vorbereitung', role: 'kampagne', dependsOn: ['freigeben', 'zielseite'], due: d('start')(-1) },
      { key: 'starten', title: 'Kampagne starten', list: 'laufzeit', role: 'kampagne', milestone: true, dependsOn: ['einrichten'], due: d('start')(0) },
      { key: 'nachsteuern', title: 'Wöchentlich nachsteuern: Kosten, Ergebnisse, schwache Varianten pausieren', list: 'laufzeit', role: 'kampagne', dependsOn: ['starten'], repeat: weekly },
      { key: 'auswerten', title: 'Kampagne auswerten: Kosten je Ergebnis, beste Variante, Lehren', list: 'laufzeit', role: 'kampagne', milestone: true, due: d('ende')(7) },
    ],
    pages: [
      {
        key: 'briefing',
        title: 'Briefing',
        body: '# Briefing\n\n## Ziel\n- Was soll passieren? (Anfragen, Anmeldungen, Verkäufe, Bekanntheit)\n- Woran messen wir es?\n\n## Zielgruppe\n- Wer, wo, Alter, Interessen, Berufe\n\n## Angebot und Botschaft\n- Was bieten wir an? Warum jetzt?\n\n## Zielseite\n- Wohin führt die Anzeige?\n\n## Budget und Laufzeit\n- Gesamtbudget, Tageslimit\n- Start und Ende\n\n## Erfolgsgrenze\n- Bis zu welchen Kosten je Anfrage lohnt es sich?',
      },
      {
        key: 'pruefen',
        title: 'Vor dem Start prüfen',
        body: '# Vor dem Start prüfen\n\n[ ] Ziel und Messung eingerichtet und getestet\n[ ] Zielgruppe nicht zu eng, nicht zu weit\n[ ] Mindestens zwei Varianten\n[ ] Tageslimit gesetzt\n[ ] Bildrechte geklärt\n[ ] Richtlinien der Plattform beachtet (z. B. bei Gesundheit, Finanzen)\n[ ] Laufzeitende im Werbekonto eingetragen',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'briefing' }, to: { kind: 'task', key: 'briefing-t' }, origin: true },
      { from: { kind: 'page', key: 'pruefen' }, to: { kind: 'task', key: 'einrichten' }, origin: true },
      { from: { kind: 'task', key: 'motive-t' }, to: { kind: 'folder', key: 'motive-f' } },
      { from: { kind: 'task', key: 'auswerten' }, to: { kind: 'folder', key: 'berichte' } },
    ],
    budget: [
      { key: 'b-media', title: 'Werbebudget (Mediakosten)', category: 'Anzeigen', area: 'intern' },
      { key: 'b-gestaltung', title: 'Gestaltung und Produktion', category: 'Erstellung', area: 'intern' },
    ],
    goals: [
      { key: 'ergebnis', title: 'Ergebnisse der Kampagne', criterion: 'Anfragen, Anmeldungen oder Verkäufe laut Messung', unit: 'Ergebnisse' },
      { key: 'kosten-je', title: 'Kosten je Ergebnis', criterion: 'Mediakosten geteilt durch Ergebnisse', unit: '€' },
    ],
    approvalSteps: [{ name: 'Freigabe', mode: 'any', roles: ['freigabe'] }],
    rules: [{ key: 'erinnern', recipe: 'A08', name: 'Vor dem Start an offene Vorbereitung erinnern', params: { anchor: 'anchor:start', workdays: 3 } }],
    pins: [{ kind: 'page', key: 'briefing' }],
    capabilities: [
      { key: 'approvals', state: 'available', note: 'Motive, Texte und Budget über eine Freigabe.' },
      { key: 'budget', state: 'available', note: 'Media- und Erstellungskosten im internen Bereich.' },
      { key: 'goals', state: 'available', note: 'Ergebnisse und Kosten je Ergebnis als Ziele.' },
    ],
    manual: [
      'Geschaltet und abgerechnet wird im Werbekonto der Plattform; Kosten und Ergebnisse tragt ihr wöchentlich in die Felder bzw. Ziele ein.',
      'Die wöchentliche Aufgabe „Nachsteuern“ nach Kampagnenende abschließen, damit sie nicht weiterläuft.',
    ],
    acceptance: 'Die Kampagne startet erst nach der Freigabe; nach dem Ende sind Kosten je Ergebnis und die beste Variante festgehalten.',
  },
];
