/**
 * Template pack 12 (ADR 0365): sales – the way to new customers. A pipeline in the board (one card per lead, the columns
 * are the stages), fields for value, probability, source and next contact, a lead form whose entries become cards, and
 * the writing that sales needs (first contact, follow-up, offer). Five variants for different ways of selling:
 * services and agencies, software with demo and trial, trades with site visit and quote, trade-fair leads, and
 * targeted outreach to a list of companies. Nothing is sent by Werft; mails go out from the own mail program.
 * Legal points only as checks – no advice, no people.
 */

const d = (anchor: string) => (offset: number) => ({ anchor, offset, unit: 'days' as const });
const weekly = { unit: 'week', interval: 1, basis: 'done' } as const;
const monthly = { unit: 'month', interval: 1, basis: 'done' } as const;

const PRIVACY = { key: 'datenschutz', label: 'Ich habe die Datenschutzhinweise gelesen', kind: 'check', required: true } as const;
const NAME = { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' } as const;
const EMAIL = { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: true, role: 'email' } as const;
const PHONE = { key: 'telefon', label: 'Telefon für Rückfragen', kind: 'phone', required: false } as const;

/** fields every sales pipeline shares – the board shows them on the card */
const VALUE = { key: 'wert', name: 'Auftragswert', kind: 'number' } as const;
const CHANCE = {
  key: 'chance',
  name: 'Wahrscheinlichkeit',
  kind: 'select',
  options: [
    { id: 'p10', name: '10 %', color: 'gray' },
    { id: 'p25', name: '25 %', color: 'blue' },
    { id: 'p50', name: '50 %', color: 'amber' },
    { id: 'p75', name: '75 %', color: 'orange' },
    { id: 'p90', name: '90 %', color: 'green' },
  ],
} as const;
const NEXT = { key: 'naechster', name: 'Nächster Kontakt', kind: 'date' } as const;
const RESULT = {
  key: 'ergebnis',
  name: 'Ergebnis',
  kind: 'select',
  options: [
    { id: 'gewonnen', name: 'Gewonnen', color: 'green' },
    { id: 'verloren', name: 'Verloren', color: 'red' },
    { id: 'spaeter', name: 'Später wieder', color: 'gray' },
  ],
} as const;
const RESULT_VIEWS = [
  { key: 'v-gewonnen', name: 'Gewonnen', filters: { field: 'ergebnis:gewonnen' } },
  { key: 'v-verloren', name: 'Verloren – Gründe auswerten', filters: { field: 'ergebnis:verloren' } },
  { key: 'v-spaeter', name: 'Später wieder ansprechen', filters: { field: 'ergebnis:spaeter' } },
] as const;

const LOSS_PAGE = {
  key: 'verlustgruende',
  title: 'Gewonnen und verloren – was wir lernen',
  body: '# Gewonnen und verloren – was wir lernen\n\nEinmal im Monat: Abgeschlossene Karten durchgehen (Ansichten „Gewonnen“ und „Verloren“).\n\n## Häufige Gründe für ein Nein\n- Preis\n- Zeitpunkt passt nicht\n- Anderer Anbieter war schon gesetzt\n- Kein echter Bedarf\n- Entscheider nicht erreicht\n\n## Was hat bei Zusagen den Ausschlag gegeben?\n\n## Was ändern wir?\n[ ] Zielkunden schärfen\n[ ] Angebot oder Preis anpassen\n[ ] Schneller nachfassen',
};

export const PAKET_12: unknown[] = [
  /* ====================================================================== T122 Sales pipeline for services */
  {
    key: 'T122',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Vertrieb: Vom Lead zum Auftrag',
    category: 'service',
    industries: ['agency', 'it', 'media'],
    summary: 'Pipeline im Board: Leads sammeln, qualifizieren, Erstgespräch, Angebot, Verhandlung, Abschluss – mit Auftragswert, Wahrscheinlichkeit, Quelle und Textbausteinen.',
    forWhom: 'Agenturen, Beratungen und Dienstleister, die neue Kunden gewinnen wollen',
    result: 'Jeder Lead hat einen nächsten Schritt – nichts versandet, und ihr seht, was in der Pipeline steckt',
    keywords: ['vertrieb', 'verkauf', 'akquise', 'neukunden', 'leads', 'pipeline', 'sales', 'crm', 'angebot', 'nachfassen', 'neugeschäft', 'new business', 'kundengewinnung'],
    purpose: 'Neue Kunden systematisch gewinnen: jeder Lead als Karte, die Spalten sind die Verkaufsschritte.',
    dataNotice: 'Nur geschäftliche Kontaktdaten – keine privaten Angaben zu Ansprechpersonen.',
    tools: ['overview', 'docs', 'files', 'intake', 'people', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Vertriebsteam: alle Mitglieder sehen die Pipeline. Kalkulationen und Preisspielräume im Bereich „Intern“ – nur fürs Team.',
    firstStep: 'Fülle die Notiz „Wen wir suchen“ aus und lege deine ersten fünf Leads als Karten in der Spalte „Neu“ an.',
    flow: ['Lead', 'Qualifizieren', 'Erstgespräch', 'Angebot', 'Verhandlung', 'Abschluss'],
    roles: [
      { key: 'vertrieb', name: 'Vertrieb', hint: 'führt die Gespräche und hält die Pipeline aktuell' },
      { key: 'leitung', name: 'Geschäftsleitung', hint: 'gibt größere Angebote frei' },
      { key: 'fach', name: 'Fachliche Unterstützung', hint: 'hilft bei Konzept und Aufwandsschätzung' },
    ],
    statuses: [
      { name: 'Neu', category: 'open' },
      { name: 'Qualifiziert', category: 'active' },
      { name: 'Erstgespräch', category: 'active' },
      { name: 'Angebot verschickt', category: 'active' },
      { name: 'Verhandlung', category: 'active' },
      { name: 'Abgeschlossen', category: 'done' },
    ],
    labels: [
      { key: 'heiss', name: 'Heiß', color: 'red' },
      { key: 'nachfassen', name: 'Nachfassen', color: 'amber' },
      { key: 'gross', name: 'Großes Volumen', color: 'violet' },
    ],
    fields: [
      VALUE,
      CHANCE,
      {
        key: 'quelle',
        name: 'Quelle',
        kind: 'select',
        options: [
          { id: 'website', name: 'Website', color: 'blue' },
          { id: 'empfehlung', name: 'Empfehlung', color: 'green' },
          { id: 'netzwerk', name: 'Netzwerk', color: 'teal' },
          { id: 'veranstaltung', name: 'Veranstaltung', color: 'violet' },
          { id: 'direkt', name: 'Direktansprache', color: 'orange' },
          { id: 'bestand', name: 'Bestandskunde', color: 'gray' },
        ],
      },
      NEXT,
      RESULT,
    ],
    views: [
      { key: 'v-heiss', name: 'Heiße Leads', filters: { label: 'heiss', done: false } },
      { key: 'v-nachfassen', name: 'Nachfassen fällig', filters: { label: 'nachfassen', done: false } },
      { key: 'v-empfehlung', name: 'Aus Empfehlungen', filters: { field: 'quelle:empfehlung' } },
      ...RESULT_VIEWS,
    ],
    areas: [{ key: 'intern', name: 'Intern', visibility: 'team' }],
    lists: [
      { key: 'pipeline', name: 'Pipeline' },
      { key: 'routine', name: 'Vertriebsroutine' },
    ],
    folders: [
      { key: 'angebote', name: 'Angebote', area: 'intern' },
      { key: 'referenzen', name: 'Referenzen und Unterlagen' },
    ],
    tasks: [
      {
        key: 'erster-lead',
        title: 'Lead: Firma – Anlass (Beispielkarte, gleich überschreiben)',
        list: 'pipeline',
        role: 'vertrieb',
        labels: ['heiss'],
        fields: { quelle: 'empfehlung', chance: 'p25' },
        description: 'So sieht ein Lead aus: Titel „Firma – worum es geht“, Ansprechperson unter Personen anlegen und verknüpfen, Auftragswert schätzen, Quelle und nächsten Kontakt eintragen. Gesprächsnotizen als Kommentar. Beim Abschluss das Feld „Ergebnis“ setzen und die Karte in „Abgeschlossen“ ziehen.',
        checklist: ['Ansprechperson und Rolle klären', 'Bedarf und Zeitrahmen verstehen', 'Budget grob einschätzen', 'Entscheidungsweg kennen'],
      },
      { key: 'zielkunden', title: 'Zielkunden beschreiben: Branche, Größe, typischer Anlass', list: 'routine', role: 'leitung', milestone: true },
      { key: 'bausteine', title: 'Textbausteine an den eigenen Ton anpassen', list: 'routine', role: 'vertrieb', dependsOn: ['zielkunden'] },
      { key: 'formular', title: 'Anfrageformular prüfen, freischalten und auf der Website verlinken', list: 'routine', role: 'vertrieb', dependsOn: ['bausteine'] },
      { key: 'recherche', title: 'Fünf neue Leads recherchieren und eintragen', list: 'routine', role: 'vertrieb', repeat: weekly },
      { key: 'durchsicht', title: 'Pipeline durchgehen: jede Karte hat einen nächsten Kontakt', list: 'routine', role: 'vertrieb', repeat: weekly, checklist: ['Karten ohne nächsten Kontakt nachtragen', 'Überfällige Kontakte heute erledigen', 'Wahrscheinlichkeiten aktualisieren', 'Abgeschlossene mit Ergebnis versehen'] },
      { key: 'auswertung', title: 'Monatsauswertung: Abschlüsse, Verluste, Pipeline-Wert', list: 'routine', role: 'leitung', repeat: monthly },
    ],
    pages: [
      {
        key: 'zielkunden-n',
        title: 'Wen wir suchen',
        body: '# Wen wir suchen\n\n## Ideale Kunden\n- Branche\n- Größe (Mitarbeitende, Umsatz)\n- Region\n\n## Typische Anlässe\n- Woran merken wir, dass jetzt Bedarf besteht?\n\n## Wer entscheidet?\n- Ansprechperson\n- Entscheider\n- Wer muss noch zustimmen?\n\n## Wann sagen wir Nein?\n- Zu klein, zu weit weg, passt fachlich nicht',
      },
      {
        key: 'leitfaden',
        title: 'Leitfaden Erstgespräch',
        body: '# Leitfaden Erstgespräch\n\n## Einstieg (2 Minuten)\n- Wer wir sind, warum wir anrufen bzw. uns treffen\n\n## Situation verstehen\n- Was läuft heute, was stört?\n- Was soll in einem Jahr anders sein?\n\n## Bedarf und Rahmen\n- Zeitrahmen\n- Budget oder Größenordnung\n- Wer entscheidet mit?\n\n## Abschluss des Gesprächs\n[ ] Nächsten Schritt mit Datum vereinbaren\n[ ] Im Feld „Nächster Kontakt“ eintragen\n[ ] Notizen als Kommentar an der Karte',
      },
      {
        key: 'textbausteine',
        title: 'Textbausteine',
        body: '# Textbausteine\n\nAn den eigenen Ton anpassen. Versendet wird aus dem eigenen Mailprogramm.\n\n## Erstansprache nach Kontakt (Veranstaltung, Empfehlung)\nGuten Tag Frau/Herr …,\n\nwir haben uns auf … kurz unterhalten bzw. … hat mir Ihren Namen genannt. Sie hatten erwähnt, dass … Genau dabei unterstützen wir Unternehmen wie … Hätten Sie in den nächsten zwei Wochen 20 Minuten für ein kurzes Gespräch?\n\nViele Grüße\n\n## Nachfassen nach dem Angebot\nGuten Tag Frau/Herr …,\n\nich wollte kurz nachhören, ob unser Angebot vom … zu Ihren Vorstellungen passt. Gibt es Fragen oder Punkte, die wir anpassen sollten?\n\nViele Grüße\n\n## Begleittext zum Angebot\nGuten Tag Frau/Herr …,\n\nwie besprochen erhalten Sie unser Angebot für … Das Wichtigste in Kürze: …\nIch melde mich am … bei Ihnen, um offene Fragen zu klären.\n\nViele Grüße',
      },
      {
        key: 'angebot-n',
        title: 'Aufbau eines Angebots',
        area: 'intern',
        body: '# Aufbau eines Angebots\n\n- Ausgangslage in den Worten des Kunden\n- Ziel und Ergebnis\n- Vorgehen in Schritten\n- Leistungen und was nicht enthalten ist\n- Zeitplan\n- Preis und Zahlungsbedingungen\n- Gültigkeit des Angebots\n- Referenzen\n\n## Vor dem Versand\n[ ] Gegenlesen lassen\n[ ] Ab festgelegtem Betrag Freigabe der Geschäftsleitung\n[ ] Nachfasstermin im Feld „Nächster Kontakt“',
      },
      LOSS_PAGE,
    ],
    links: [
      { from: { kind: 'page', key: 'zielkunden-n' }, to: { kind: 'task', key: 'zielkunden' }, origin: true },
      { from: { kind: 'page', key: 'textbausteine' }, to: { kind: 'task', key: 'bausteine' }, origin: true },
      { from: { kind: 'page', key: 'verlustgruende' }, to: { kind: 'task', key: 'auswertung' }, origin: true },
    ],
    forms: [
      {
        key: 'anfrage',
        title: 'Projektanfrage',
        intro: 'Erzählen Sie uns kurz, worum es geht – wir melden uns innerhalb von zwei Werktagen.',
        confirm: 'Danke für Ihre Anfrage! Wir melden uns in Kürze bei Ihnen.',
        fields: [
          { key: 'firma', label: 'Unternehmen', kind: 'text', required: true, role: 'subject' },
          NAME,
          EMAIL,
          PHONE,
          { key: 'anliegen', label: 'Worum geht es?', kind: 'long', required: true },
          { key: 'zeitraum', label: 'Wann soll es losgehen?', kind: 'choice', required: false, options: ['So bald wie möglich', 'In den nächsten drei Monaten', 'Später in diesem Jahr', 'Noch offen'] },
          { key: 'budget', label: 'Geplanter Rahmen', kind: 'choice', required: false, options: ['Noch offen', 'bis 5.000 €', '5.000–20.000 €', 'über 20.000 €'] },
          { key: 'quelle', label: 'Wie sind Sie auf uns aufmerksam geworden?', kind: 'choice', required: false, options: ['Suche im Internet', 'Empfehlung', 'Veranstaltung', 'Soziale Netzwerke', 'Sonstiges'] },
          PRIVACY,
        ],
      },
    ],
    rules: [
      { key: 'anfrage-lead', recipe: 'A09', name: 'Neue Anfrage als Lead in die Pipeline', form: 'anfrage', list: 'pipeline', params: { title: 'Lead: {subject}', checklist: ['Innerhalb von zwei Werktagen melden', 'Bedarf im Erstgespräch klären', 'Auftragswert und Wahrscheinlichkeit eintragen'], assignTo: { kind: 'role', roleKey: 'vertrieb' }, dueInWorkdays: 2 } },
    ],
    goals: [
      { key: 'gespraeche', title: 'Erstgespräche im Monat', criterion: 'Anzahl der Karten, die in „Erstgespräch“ kamen', unit: 'Gespräche' },
      { key: 'quote', title: 'Abschlussquote', criterion: 'Gewonnene geteilt durch abgeschlossene Karten', unit: '%' },
    ],
    pins: [
      { kind: 'page', key: 'zielkunden-n' },
      { kind: 'page', key: 'textbausteine' },
    ],
    modules: [
      {
        key: 'freigabe',
        name: 'Freigabe großer Angebote',
        summary: 'Angebote ab einem festgelegten Betrag gibt die Geschäftsleitung vor dem Versand frei.',
        defaultOn: false,
        tools: ['approvals'],
        approvalSteps: [{ name: 'Geschäftsleitung', mode: 'any', roles: ['leitung'] }],
        tasks: [{ key: 'grenze', title: 'Betrag festlegen, ab dem ein Angebot freigegeben wird', list: 'routine', role: 'leitung' }],
      },
      {
        key: 'bestand',
        name: 'Bestandskunden ausbauen',
        summary: 'Zweimal im Jahr Bestandskunden durchgehen: zufrieden? weiterer Bedarf? Empfehlung erbitten.',
        defaultOn: false,
        tools: [],
        tasks: [
          { key: 'bestand-liste', title: 'Bestandskunden durchgehen und Gesprächsanlässe notieren', list: 'routine', role: 'vertrieb', repeat: { unit: 'month', interval: 6, basis: 'done' } },
          { key: 'empfehlung', title: 'Zufriedene Kunden um eine Empfehlung bitten', list: 'routine', role: 'vertrieb', dependsOn: ['bestand-liste'] },
        ],
      },
    ],
    capabilities: [
      { key: 'forms', state: 'available', note: 'Projektanfrage als Formularentwurf für die Website – jede Anfrage wird zur Karte in der Pipeline.' },
      { key: 'rules', state: 'available', note: 'Regel „Neue Anfrage als Lead“ (pausiert, bis ihr sie einschaltet).' },
      { key: 'goals', state: 'available', note: 'Erstgespräche im Monat und Abschlussquote als Ziele.' },
    ],
    manual: [
      'Mails versendet ihr aus dem eigenen Mailprogramm; die Textbausteine liegen als Notiz bereit.',
      'Werbliche E-Mails und Anrufe ohne Einwilligung sind in Deutschland auch gegenüber Unternehmen eingeschränkt (§ 7 UWG) – vor einer Kaltansprache prüfen, welcher Weg erlaubt ist. Kein Rechtsrat.',
      'Summen über alle Karten (Pipeline-Wert) rechnet ihr in der Tabellenansicht bzw. beim Export – eine gewichtete Prognose gibt es nicht.',
    ],
    acceptance: 'Jede offene Karte hat einen nächsten Kontakt; abgeschlossene Karten tragen ein Ergebnis, und einmal im Monat ist ausgewertet, warum.',
    workpath: [
      { title: 'Lead erfassen', tool: 'tasks', creates: 'Karte in „Neu“ – von Hand oder aus dem Anfrageformular', separate: 'Ansprechperson unter Personen' },
      { title: 'Erstgespräch', tool: 'tasks', creates: 'Notizen als Kommentar, nächster Kontakt als Datum' },
      { title: 'Angebot', tool: 'files', creates: 'Angebot im Ordner „Angebote“ (intern), an die Karte geheftet' },
      { title: 'Abschluss', tool: 'tasks', creates: 'Ergebnis „Gewonnen“ oder „Verloren“ – gewonnene Aufträge als eigenes Projekt anlegen' },
    ],
  },

  /* ====================================================================== T123 Software: demo and trial */
  {
    key: 'T123',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Software verkaufen: Demo und Testphase',
    category: 'service',
    industries: ['it'],
    summary: 'Für Softwareanbieter: Demo-Anfragen, Demo, begleitete Testphase mit Kontaktpunkten, Angebot nach Paket und Lizenzen, Abschluss und Übergabe ans Onboarding.',
    forWhom: 'Softwareanbieter und SaaS-Teams im B2B-Vertrieb',
    result: 'Aus Testphasen werden zahlende Kunden – keiner verliert sich nach der Demo',
    keywords: ['saas', 'software', 'demo', 'testphase', 'trial', 'lizenz', 'vertrieb', 'leads', 'pipeline', 'abo', 'b2b', 'onboarding', 'verkauf'],
    purpose: 'Interessenten über Demo und Testphase zum Abschluss führen.',
    dataNotice: 'Nur geschäftliche Kontaktdaten. Zugänge zur Testumgebung nicht in Werft ablegen.',
    tools: ['overview', 'docs', 'files', 'intake', 'people', 'events', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Vertriebsteam: alle sehen die Pipeline. Preisspielräume und Rabatte im Bereich „Intern“ – nur fürs Team.',
    firstStep: 'Pass das Formular „Demo anfragen“ an, schalte es frei und verlinke es auf der Website.',
    flow: ['Anfrage', 'Demo', 'Testphase', 'Angebot', 'Abschluss', 'Onboarding'],
    roles: [
      { key: 'vertrieb', name: 'Vertrieb', hint: 'führt Demos und begleitet die Testphase' },
      { key: 'technik', name: 'Technischer Ansprechpartner', hint: 'beantwortet Fachfragen, richtet Testzugänge ein' },
      { key: 'leitung', name: 'Vertriebsleitung', hint: 'gibt Rabatte frei' },
    ],
    statuses: [
      { name: 'Anfrage', category: 'open' },
      { name: 'Demo vereinbart', category: 'active' },
      { name: 'Testphase', category: 'active' },
      { name: 'Angebot', category: 'active' },
      { name: 'Abgeschlossen', category: 'done' },
    ],
    labels: [
      { key: 'aktiv', name: 'Nutzt den Test aktiv', color: 'green' },
      { key: 'still', name: 'Kein Login seit Tagen', color: 'amber' },
      { key: 'einwand', name: 'Offener Einwand', color: 'red' },
    ],
    fields: [
      {
        key: 'paket',
        name: 'Paket',
        kind: 'select',
        options: [
          { id: 'start', name: 'Start', color: 'gray' },
          { id: 'team', name: 'Team', color: 'blue' },
          { id: 'business', name: 'Business', color: 'violet' },
          { id: 'individuell', name: 'Individuell', color: 'orange' },
        ],
      },
      { key: 'lizenzen', name: 'Lizenzen', kind: 'number' },
      { key: 'jahreswert', name: 'Jahreswert', kind: 'number' },
      { key: 'testende', name: 'Testphase endet', kind: 'date' },
      CHANCE,
      RESULT,
    ],
    views: [
      { key: 'v-still', name: 'Testphase ohne Nutzung', filters: { label: 'still', done: false } },
      { key: 'v-einwand', name: 'Offene Einwände', filters: { label: 'einwand', done: false } },
      { key: 'v-business', name: 'Business und Individuell', filters: { field: 'paket:business' } },
      ...RESULT_VIEWS,
    ],
    areas: [{ key: 'intern', name: 'Intern', visibility: 'team' }],
    lists: [
      { key: 'pipeline', name: 'Interessenten' },
      { key: 'routine', name: 'Vertriebsroutine' },
    ],
    folders: [
      { key: 'demo-f', name: 'Demo und Präsentation' },
      { key: 'angebote', name: 'Angebote und Verträge', area: 'intern' },
    ],
    tasks: [
      {
        key: 'beispiel',
        title: 'Interessent: Firma – Anwendungsfall (Beispielkarte, gleich überschreiben)',
        list: 'pipeline',
        role: 'vertrieb',
        fields: { paket: 'team', chance: 'p25' },
        description: 'Eine Karte je Interessent. Paket, Lizenzen und Testende eintragen; Gesprächsnotizen als Kommentar. Nach dem Abschluss „Ergebnis“ setzen und die Karte in „Abgeschlossen“ ziehen.',
        checklist: ['Anwendungsfall verstanden', 'Demo gehalten', 'Testzugang eingerichtet', 'Kontaktpunkte der Testphase eingeplant', 'Angebot verschickt'],
      },
      { key: 'demo-skript', title: 'Demo-Ablauf festlegen: 30 Minuten, drei Kernfälle', list: 'routine', role: 'vertrieb', milestone: true },
      { key: 'demo-umgebung', title: 'Demo-Umgebung mit glaubwürdigen Beispieldaten einrichten', list: 'routine', role: 'technik', dependsOn: ['demo-skript'] },
      { key: 'formular', title: 'Formular „Demo anfragen“ freischalten und auf der Website verlinken', list: 'routine', role: 'vertrieb', dependsOn: ['demo-skript'] },
      { key: 'durchsicht', title: 'Testphasen durchgehen: wer nutzt, wer nicht, wer läuft bald aus', list: 'routine', role: 'vertrieb', repeat: weekly, checklist: ['Labels „aktiv“ und „still“ aktualisieren', 'Stille Tests persönlich anrufen', 'Auslaufende Tests: Angebot vorbereiten'] },
      { key: 'auswertung', title: 'Monatsauswertung: Demos, Tests, Abschlüsse, Gründe', list: 'routine', role: 'leitung', repeat: monthly },
    ],
    pages: [
      {
        key: 'demo-n',
        title: 'Ablauf einer Demo',
        body: '# Ablauf einer Demo\n\n## Vorher\n[ ] Website und Branche des Interessenten anschauen\n[ ] Anwendungsfall aus der Anfrage notieren\n\n## In der Demo (30 Minuten)\n- 5 Minuten: Was wollen Sie lösen?\n- 15 Minuten: Drei Kernfälle am Beispiel des Interessenten zeigen\n- 5 Minuten: Fragen\n- 5 Minuten: Testphase und nächster Termin vereinbaren\n\n## Danach\n[ ] Testzugang einrichten\n[ ] Testende im Feld eintragen\n[ ] Kontaktpunkte der Testphase einplanen',
      },
      {
        key: 'testphase-n',
        title: 'Begleitung der Testphase',
        body: '# Begleitung der Testphase\n\nTestphasen ohne Begleitung enden meist still. Feste Kontaktpunkte:\n\n- **Tag 1:** Willkommen, Zugang, eine Sache, die man zuerst ausprobieren sollte\n- **Tag 3:** Kurzer Anruf – klappt der Einstieg?\n- **Tag 7:** Tipp zu einer Funktion, die zum Anwendungsfall passt\n- **Drei Tage vor Testende:** Angebot und Gespräch über Paket und Lizenzen\n- **Testende:** Entscheidung erfragen, Test ggf. einmal verlängern\n\n## Mail Tag 1\nHallo …,\n\nIhr Testzugang ist eingerichtet. Am schnellsten sehen Sie den Nutzen, wenn Sie zuerst … ausprobieren. Ich melde mich in zwei Tagen kurz – bei Fragen gern jederzeit.\n\nViele Grüße',
      },
      {
        key: 'einwaende',
        title: 'Häufige Einwände',
        body: '# Häufige Einwände\n\n## „Zu teuer“\n- Was kostet das Problem heute (Zeit, Fehler)?\n- Kleineres Paket zum Einstieg?\n\n## „Wir haben schon ein Werkzeug“\n- Was fehlt dort? Wie aufwendig wäre der Umstieg?\n\n## „Datenschutz und Hosting“\n- Serverstandort, Auftragsverarbeitungsvertrag, technische und organisatorische Maßnahmen bereithalten\n\n## „Jetzt nicht“\n- Ergebnis „Später wieder“ und Datum für die nächste Ansprache',
      },
      LOSS_PAGE,
    ],
    links: [
      { from: { kind: 'page', key: 'demo-n' }, to: { kind: 'task', key: 'demo-skript' }, origin: true },
      { from: { kind: 'task', key: 'demo-skript' }, to: { kind: 'folder', key: 'demo-f' } },
      { from: { kind: 'page', key: 'testphase-n' }, to: { kind: 'task', key: 'durchsicht' }, origin: true },
      { from: { kind: 'page', key: 'verlustgruende' }, to: { kind: 'task', key: 'auswertung' }, origin: true },
    ],
    forms: [
      {
        key: 'demo',
        title: 'Demo anfragen',
        intro: 'In 30 Minuten zeigen wir Ihnen, wie Sie … mit unserer Software lösen. Schlagen Sie uns gern einen Zeitraum vor.',
        confirm: 'Danke! Wir melden uns innerhalb eines Werktags mit Terminvorschlägen.',
        fields: [
          { key: 'firma', label: 'Unternehmen', kind: 'text', required: true, role: 'subject' },
          NAME,
          EMAIL,
          PHONE,
          { key: 'nutzer', label: 'Wie viele Personen würden die Software nutzen?', kind: 'choice', required: false, options: ['1–5', '6–20', '21–100', 'mehr als 100'] },
          { key: 'fall', label: 'Was möchten Sie damit lösen?', kind: 'long', required: true },
          { key: 'heute', label: 'Was nutzen Sie heute dafür?', kind: 'text', required: false },
          PRIVACY,
        ],
      },
    ],
    rules: [
      { key: 'demo-lead', recipe: 'A09', name: 'Demo-Anfrage als Interessent anlegen', form: 'demo', list: 'pipeline', params: { title: 'Interessent: {subject}', checklist: ['Innerhalb eines Werktags Termine vorschlagen', 'Demo vorbereiten', 'Demo halten und Testphase vereinbaren'], assignTo: { kind: 'role', roleKey: 'vertrieb' }, dueInWorkdays: 1 } },
    ],
    goals: [
      { key: 'demos', title: 'Demos im Monat', criterion: 'Gehaltene Demos', unit: 'Demos' },
      { key: 'test-quote', title: 'Testphasen, die zu Kunden werden', criterion: 'Gewonnene geteilt durch beendete Testphasen', unit: '%' },
    ],
    pins: [
      { kind: 'page', key: 'demo-n' },
      { kind: 'page', key: 'testphase-n' },
    ],
    modules: [
      {
        key: 'rabatt',
        name: 'Rabatte freigeben',
        summary: 'Rabatte über dem Standard gibt die Vertriebsleitung frei, bevor das Angebot rausgeht.',
        defaultOn: false,
        tools: ['approvals'],
        approvalSteps: [{ name: 'Vertriebsleitung', mode: 'any', roles: ['leitung'] }],
        tasks: [{ key: 'rabattregel', title: 'Rabattregeln festlegen: bis wie viel Prozent ohne Freigabe', list: 'routine', role: 'leitung' }],
      },
    ],
    capabilities: [
      { key: 'forms', state: 'available', note: '„Demo anfragen“ als Formularentwurf – jede Anfrage wird zur Karte.' },
      { key: 'events', state: 'available', note: 'Demos als Termine mit Uhrzeit, mit der Karte verknüpft.' },
      { key: 'goals', state: 'available', note: 'Demos im Monat und Umwandlung von Testphasen als Ziele.' },
    ],
    manual: [
      'Ob jemand den Test nutzt, seht ihr in eurer Software – Werft hält das nur über die Labels „aktiv“ und „still“ fest.',
      'Testzugänge und Passwörter gehören nicht in Werft.',
      'Nach dem Abschluss das Onboarding als eigenes Projekt anlegen, z. B. mit der Vorlage „Kunden-Onboarding“.',
    ],
    acceptance: 'Jede Testphase hat ein eingetragenes Ende und geplante Kontaktpunkte; nach Ablauf ist sie entschieden.',
    workpath: [
      { title: 'Anfrage', tool: 'intake', creates: 'Eingang aus „Demo anfragen“, daraus die Karte' },
      { title: 'Demo', tool: 'events', creates: 'Termin mit Uhrzeit, mit der Karte verknüpft' },
      { title: 'Testphase', tool: 'tasks', creates: 'Testende im Feld, Kontaktpunkte als Unteraufgaben' },
      { title: 'Abschluss', tool: 'tasks', creates: 'Ergebnis setzen – Onboarding als eigenes Projekt' },
    ],
  },

  /* ====================================================================== T124 Trades: inquiry to order */
  {
    key: 'T124',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Anfragen bis zum Auftrag im Handwerk',
    category: 'service',
    industries: ['construction', 'gardening', 'energy'],
    summary: 'Für Betriebe mit vielen Anfragen: Anfrage aufnehmen, Besichtigung, Aufmaß, Angebot, Nachfassen, Auftrag – mit Objektort, Angebotssumme und Fotos aus dem Formular.',
    forWhom: 'Handwerks-, Garten- und Solarbetriebe',
    result: 'Keine Anfrage bleibt liegen, Angebote werden nachgefasst und mehr davon zu Aufträgen',
    keywords: ['handwerk', 'anfrage', 'angebot', 'besichtigung', 'aufmaß', 'auftrag', 'nachfassen', 'kundenanfrage', 'vertrieb', 'akquise', 'photovoltaik', 'garten', 'sanierung'],
    purpose: 'Alle Anfragen bis zur Zu- oder Absage im Blick behalten.',
    dataNotice: 'Nur Angaben, die für Angebot und Termin nötig sind.',
    tools: ['overview', 'docs', 'files', 'intake', 'people', 'events'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Betriebsteam: alle sehen die Anfragen. Kalkulation im Bereich „Intern“ – nur fürs Team.',
    firstStep: 'Schalte das Anfrageformular frei und trage offene Anfragen aus Telefon und Mail als Karten ein.',
    flow: ['Anfrage', 'Besichtigung', 'Aufmaß', 'Angebot', 'Nachfassen', 'Auftrag'],
    roles: [
      { key: 'buero', name: 'Büro', hint: 'nimmt Anfragen an und vereinbart Termine' },
      { key: 'meister', name: 'Meister oder Bauleitung', hint: 'besichtigt und kalkuliert' },
    ],
    statuses: [
      { name: 'Neue Anfrage', category: 'open' },
      { name: 'Besichtigung geplant', category: 'active' },
      { name: 'Angebot in Arbeit', category: 'active' },
      { name: 'Angebot beim Kunden', category: 'active' },
      { name: 'Entschieden', category: 'done' },
    ],
    labels: [
      { key: 'eilig', name: 'Eilt', color: 'red' },
      { key: 'foerderung', name: 'Förderung möglich', color: 'green' },
      { key: 'nachfassen', name: 'Nachfassen', color: 'amber' },
    ],
    fields: [
      { key: 'ort', name: 'Objektort', kind: 'text' },
      {
        key: 'art',
        name: 'Art der Arbeit',
        kind: 'select',
        options: [
          { id: 'reparatur', name: 'Reparatur', color: 'gray' },
          { id: 'neubau', name: 'Neubau', color: 'blue' },
          { id: 'sanierung', name: 'Sanierung', color: 'orange' },
          { id: 'wartung', name: 'Wartung', color: 'teal' },
        ],
      },
      { key: 'summe', name: 'Angebotssumme', kind: 'number' },
      { key: 'besichtigung', name: 'Besichtigung am', kind: 'date' },
      NEXT,
      RESULT,
    ],
    views: [
      { key: 'v-eilig', name: 'Eilt', filters: { label: 'eilig', done: false } },
      { key: 'v-nachfassen', name: 'Angebote nachfassen', filters: { label: 'nachfassen', done: false } },
      { key: 'v-sanierung', name: 'Sanierungen', filters: { field: 'art:sanierung' } },
      ...RESULT_VIEWS,
    ],
    areas: [{ key: 'intern', name: 'Intern', visibility: 'team' }],
    lists: [
      { key: 'anfragen', name: 'Anfragen' },
      { key: 'routine', name: 'Büro' },
    ],
    folders: [
      { key: 'fotos', name: 'Fotos und Aufmaße' },
      { key: 'angebote', name: 'Angebote', area: 'intern' },
    ],
    tasks: [
      {
        key: 'beispiel',
        title: 'Anfrage: Name – Ort – Arbeit (Beispielkarte, gleich überschreiben)',
        list: 'anfragen',
        role: 'buero',
        fields: { art: 'reparatur' },
        description: 'Eine Karte je Anfrage. Objektort, Art und Besichtigungstermin eintragen, Fotos anheften. Nach dem Versand des Angebots ein Datum für „Nächster Kontakt“ setzen (meist eine Woche).',
        checklist: ['Rückruf innerhalb eines Werktags', 'Besichtigung vereinbart', 'Aufmaß und Fotos', 'Angebot verschickt', 'Nachgefasst'],
      },
      { key: 'formular', title: 'Anfrageformular freischalten und auf Website und Google-Profil verlinken', list: 'routine', role: 'buero', milestone: true },
      { key: 'vorlage', title: 'Angebotsvorlage und Textbausteine aktualisieren', list: 'routine', role: 'meister' },
      { key: 'durchsicht', title: 'Anfragen durchgehen: Rückrufe, Termine, Angebote nachfassen', list: 'routine', role: 'buero', repeat: weekly, checklist: ['Neue Anfragen zurückgerufen', 'Angebote älter als eine Woche nachgefasst', 'Entschiedene mit Ergebnis versehen'] },
      { key: 'auswertung', title: 'Quartalsblick: Anfragen, Angebote, Aufträge, Absagegründe', list: 'routine', role: 'meister', repeat: { unit: 'month', interval: 3, basis: 'done' } },
    ],
    pages: [
      {
        key: 'besichtigung-n',
        title: 'Checkliste Besichtigung',
        body: '# Checkliste Besichtigung\n\n[ ] Zugang, Parken, Strom und Wasser vor Ort\n[ ] Maße aufnehmen\n[ ] Fotos von allen betroffenen Stellen\n[ ] Besonderheiten (Altbau, Asbestverdacht, Denkmalschutz)\n[ ] Wunschtermin und Budget des Kunden\n[ ] Förderung möglich? Dann Label setzen\n[ ] Angebot bis wann zugesagt?',
      },
      {
        key: 'nachfassen-n',
        title: 'Nachfassen am Telefon',
        body: '# Nachfassen am Telefon\n\n„Guten Tag, hier ist … von … Wir hatten Ihnen am … ein Angebot für … geschickt. Ich wollte fragen, ob noch etwas offen ist oder ob wir etwas anpassen sollen.“\n\n## Wenn der Preis zu hoch ist\n- Was ist der wichtigste Teil? Lässt sich der Umfang aufteilen?\n\n## Wenn schon jemand anderes beauftragt ist\n- Freundlich bedanken, Grund notieren, Ergebnis „Verloren“',
      },
      LOSS_PAGE,
    ],
    links: [
      { from: { kind: 'page', key: 'besichtigung-n' }, to: { kind: 'task', key: 'beispiel' } },
      { from: { kind: 'page', key: 'nachfassen-n' }, to: { kind: 'task', key: 'durchsicht' }, origin: true },
      { from: { kind: 'task', key: 'beispiel' }, to: { kind: 'folder', key: 'fotos' } },
      { from: { kind: 'page', key: 'verlustgruende' }, to: { kind: 'task', key: 'auswertung' }, origin: true },
    ],
    forms: [
      {
        key: 'anfrage',
        title: 'Anfrage',
        intro: 'Beschreiben Sie kurz Ihr Vorhaben – gern mit Fotos. Wir rufen Sie innerhalb eines Werktags zurück.',
        confirm: 'Danke für Ihre Anfrage! Wir melden uns innerhalb eines Werktags.',
        fields: [
          NAME,
          EMAIL,
          { key: 'telefon', label: 'Telefon', kind: 'phone', required: true },
          { key: 'ort', label: 'Ort des Vorhabens (Straße, PLZ, Ort)', kind: 'text', required: true, role: 'subject' },
          { key: 'art', label: 'Worum geht es?', kind: 'choice', required: true, options: ['Reparatur', 'Neubau', 'Sanierung', 'Wartung', 'Sonstiges'] },
          { key: 'beschreibung', label: 'Beschreibung', kind: 'long', required: true },
          { key: 'fotos', label: 'Fotos', kind: 'file', required: false },
          { key: 'wann', label: 'Wann soll es gemacht werden?', kind: 'choice', required: false, options: ['So schnell wie möglich', 'In den nächsten drei Monaten', 'Später', 'Noch offen'] },
          PRIVACY,
        ],
      },
    ],
    rules: [
      { key: 'anfrage-karte', recipe: 'A09', name: 'Neue Anfrage als Karte anlegen', form: 'anfrage', list: 'anfragen', params: { title: 'Anfrage: {name} – {subject}', checklist: ['Innerhalb eines Werktags zurückrufen', 'Besichtigung vereinbaren', 'Angebot erstellen'], assignTo: { kind: 'role', roleKey: 'buero' }, dueInWorkdays: 1 } },
    ],
    pins: [{ kind: 'page', key: 'besichtigung-n' }],
    modules: [],
    capabilities: [
      { key: 'forms', state: 'available', note: 'Anfrageformular mit Foto-Upload – jede Anfrage wird zur Karte.' },
      { key: 'events', state: 'available', note: 'Besichtigungen als Termine mit Ort.' },
    ],
    manual: [
      'Angebot und Rechnung schreibt ihr weiter in eurer Handwerkersoftware; das PDF heftet ihr an die Karte.',
      'Den gewonnenen Auftrag als eigenes Projekt anlegen, z. B. mit „Handwerksauftrag beim Kunden“ oder „Bauvorhaben von Angebot bis Abnahme“.',
    ],
    acceptance: 'Jede Anfrage ist innerhalb eines Werktags beantwortet, und jedes Angebot ist nach spätestens einer Woche nachgefasst.',
  },

  /* ====================================================================== T125 Trade-fair leads */
  {
    key: 'T125',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Messekontakte nachfassen',
    category: 'communication',
    industries: ['manufacturing', 'it', 'agency'],
    summary: 'Kontakte am Stand per Formular erfassen und nach A, B, C einordnen; innerhalb von 48 Stunden melden, A-Kontakte persönlich, Auswertung nach vier Wochen.',
    forWhom: 'Unternehmen, die auf Messen und Fachveranstaltungen Kunden gewinnen',
    result: 'Aus Visitenkarten werden Gespräche – noch bevor die Konkurrenz sich meldet',
    keywords: ['messe', 'messekontakte', 'leads', 'nachfassen', 'visitenkarten', 'veranstaltung', 'vertrieb', 'follow-up', 'akquise', 'fachmesse', 'standgespräch'],
    purpose: 'Messekontakte schnell und geordnet zu Gesprächen machen.',
    dataNotice: 'Nur geschäftliche Kontaktdaten – mit Einverständnis zur Kontaktaufnahme.',
    tools: ['overview', 'docs', 'files', 'intake', 'people', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Standteam und Vertrieb sehen alle Kontakte.',
    firstStep: 'Trage den Messetag als Stichtag ein und öffne das Formular „Standgespräch“ auf den Tablets am Stand.',
    flow: ['Vorbereiten', 'Erfassen', 'Einordnen', 'Innerhalb 48 h melden', 'Gespräch', 'Auswerten'],
    roles: [
      { key: 'stand', name: 'Standteam', hint: 'erfasst Gespräche am Stand' },
      { key: 'vertrieb', name: 'Vertrieb', hint: 'fasst nach' },
    ],
    anchors: [{ key: 'messe', name: 'Erster Messetag' }],
    statuses: [
      { name: 'Erfasst', category: 'open' },
      { name: 'Angeschrieben', category: 'active' },
      { name: 'Gespräch vereinbart', category: 'active' },
      { name: 'Übergeben an Vertrieb', category: 'done' },
    ],
    labels: [
      { key: 'a', name: 'A – konkreter Bedarf', color: 'red' },
      { key: 'b', name: 'B – Interesse', color: 'amber' },
      { key: 'c', name: 'C – Information', color: 'gray' },
    ],
    fields: [
      { key: 'thema', name: 'Thema am Stand', kind: 'text' },
      NEXT,
      RESULT,
    ],
    views: [
      { key: 'v-a', name: 'A-Kontakte', filters: { label: 'a', done: false } },
      { key: 'v-b', name: 'B-Kontakte', filters: { label: 'b', done: false } },
      { key: 'v-c', name: 'C-Kontakte', filters: { label: 'c', done: false } },
    ],
    lists: [
      { key: 'kontakte', name: 'Messekontakte' },
      { key: 'orga', name: 'Vorbereitung und Auswertung' },
    ],
    folders: [{ key: 'material', name: 'Unterlagen zum Nachsenden' }],
    tasks: [
      { key: 'ziele', title: 'Ziel festlegen: wie viele A-Kontakte, welche Themen', list: 'orga', role: 'vertrieb', due: d('messe')(-21), milestone: true },
      { key: 'material-t', title: 'Unterlagen zum Nachsenden bereitlegen', list: 'orga', role: 'vertrieb', dependsOn: ['ziele'], due: d('messe')(-10) },
      { key: 'formular', title: 'Formular „Standgespräch“ freischalten und auf den Tablets testen', list: 'orga', role: 'stand', due: d('messe')(-3) },
      { key: 'einweisen', title: 'Standteam einweisen: A/B/C-Einordnung und Einverständnis', list: 'orga', role: 'vertrieb', due: d('messe')(-1) },
      { key: 'einordnen', title: 'Alle Kontakte einordnen und Labels A, B, C setzen', list: 'orga', role: 'vertrieb', due: d('messe')(1) },
      { key: 'a-melden', title: 'A-Kontakte persönlich anrufen', list: 'orga', role: 'vertrieb', dependsOn: ['einordnen'], due: d('messe')(2) },
      { key: 'b-melden', title: 'B-Kontakte mit Unterlagen anschreiben', list: 'orga', role: 'vertrieb', dependsOn: ['einordnen'], due: d('messe')(3) },
      { key: 'auswerten', title: 'Messe auswerten: Kontakte, Gespräche, erste Aufträge', list: 'orga', role: 'vertrieb', due: d('messe')(28), milestone: true },
    ],
    pages: [
      {
        key: 'einordnung',
        title: 'A, B oder C?',
        body: '# A, B oder C?\n\n- **A – konkreter Bedarf:** Projekt in den nächsten sechs Monaten, Budget oder Entscheider bekannt. Persönlich anrufen innerhalb von 48 Stunden.\n- **B – Interesse:** passt zu uns, aber kein Zeitpunkt. Mail mit Unterlagen, nach drei Wochen nachfassen.\n- **C – Information:** Studierende, Wettbewerber, Neugier. Nur auf Wunsch Unterlagen.\n\n## Am Stand immer fragen\n[ ] Einverständnis zur Kontaktaufnahme\n[ ] Was ist der Anlass Ihres Besuchs?\n[ ] Bis wann soll etwas passieren?',
      },
      {
        key: 'mail-n',
        title: 'Mail nach der Messe',
        body: '# Mail nach der Messe\n\nBetreff: Unser Gespräch auf der …\n\nGuten Tag Frau/Herr …,\n\nvielen Dank für das Gespräch an unserem Stand. Sie hatten nach … gefragt – anbei die versprochenen Unterlagen. Passt Ihnen ein kurzes Gespräch in der nächsten Woche, um das für Ihren Fall durchzugehen?\n\nViele Grüße',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'einordnung' }, to: { kind: 'task', key: 'einweisen' }, origin: true },
      { from: { kind: 'page', key: 'mail-n' }, to: { kind: 'task', key: 'b-melden' }, origin: true },
      { from: { kind: 'task', key: 'material-t' }, to: { kind: 'folder', key: 'material' } },
    ],
    forms: [
      {
        key: 'stand',
        title: 'Standgespräch',
        intro: 'Am Stand ausfüllen – gemeinsam mit der Besucherin oder dem Besucher.',
        confirm: 'Gespeichert. Danke!',
        fields: [
          { key: 'firma', label: 'Unternehmen', kind: 'text', required: true, role: 'subject' },
          NAME,
          EMAIL,
          { key: 'telefon', label: 'Telefon', kind: 'phone', required: false },
          { key: 'interesse', label: 'Einordnung', kind: 'choice', required: true, options: ['A – konkreter Bedarf', 'B – Interesse', 'C – Information'] },
          { key: 'thema', label: 'Worum ging es?', kind: 'long', required: false },
          { key: 'einverstanden', label: 'Ich bin einverstanden, dass Sie mich zu meiner Anfrage kontaktieren', kind: 'check', required: true },
          PRIVACY,
        ],
      },
    ],
    rules: [
      { key: 'a-kontakt', recipe: 'A09', name: 'A-Kontakte sofort als Karte', form: 'stand', list: 'kontakte', params: { field: 'interesse', equals: 'A – konkreter Bedarf', title: 'A-Kontakt: {subject}', checklist: ['Innerhalb von 48 Stunden anrufen', 'Gespräch vereinbaren'], assignTo: { kind: 'role', roleKey: 'vertrieb' }, dueInWorkdays: 2 } },
      { key: 'b-kontakt', recipe: 'A09', name: 'B-Kontakte als Karte', form: 'stand', list: 'kontakte', params: { field: 'interesse', equals: 'B – Interesse', title: 'B-Kontakt: {subject}', checklist: ['Mail mit Unterlagen', 'Nach drei Wochen nachfassen'], assignTo: { kind: 'role', roleKey: 'vertrieb' }, dueInWorkdays: 3 } },
      { key: 'erinnern', recipe: 'A08', name: 'Vor der Messe an offene Vorbereitung erinnern', params: { anchor: 'anchor:messe', workdays: 5 } },
    ],
    goals: [{ key: 'a-ziel', title: 'A-Kontakte von der Messe', criterion: 'Anzahl der Kontakte mit Label A', unit: 'Kontakte' }],
    pins: [{ kind: 'page', key: 'einordnung' }],
    modules: [],
    capabilities: [
      { key: 'forms', state: 'available', note: 'Standgespräch als Formular für Tablet oder Handy; A- und B-Kontakte werden sofort zu Karten.' },
      { key: 'rules', state: 'available', note: 'Regeln für A- und B-Kontakte und eine Erinnerung vor der Messe (pausiert).' },
    ],
    manual: [
      'Den Messeauftritt selbst (Stand, Logistik) plant ihr mit der Vorlage „Messeauftritt“.',
      'Wer Visitenkarten statt Formular sammelt, trägt sie nach der Messe als Karten ein.',
      'Labels A, B, C setzt ihr an der Karte; die Regel ordnet die Karte nur der richtigen Person zu.',
    ],
    acceptance: 'Alle A-Kontakte sind innerhalb von 48 Stunden angerufen, alle B-Kontakte innerhalb von drei Tagen angeschrieben.',
  },

  /* ====================================================================== T126 Targeted outreach */
  {
    key: 'T126',
    contentVersion: 1,
    schemaVersion: 1,
    name: 'Wunschkunden gezielt ansprechen',
    category: 'communication',
    industries: ['agency', 'it', 'manufacturing'],
    summary: 'Eine Liste von Wunschkunden recherchieren und in mehreren Kontaktpunkten ansprechen – Brief, Anruf, Netzwerk – bis zum Termin oder einem klaren Nein.',
    forWhom: 'Agenturen, Softwareanbieter und Dienstleister mit klarer Zielgruppe',
    result: 'Gespräche mit den Unternehmen, die ihr wirklich als Kunden wollt',
    keywords: ['akquise', 'kaltakquise', 'outbound', 'wunschkunden', 'zielkunden', 'account based', 'abm', 'kampagne', 'direktansprache', 'neukunden', 'vertrieb', 'linkedin'],
    purpose: 'Ausgewählte Unternehmen über mehrere Kontaktpunkte gezielt ansprechen.',
    dataNotice: 'Nur geschäftliche, öffentlich zugängliche Angaben zu Unternehmen und Ansprechpersonen.',
    tools: ['overview', 'docs', 'files', 'people', 'goals'],
    home: 'tasks',
    rights: 'R1',
    rightsText: 'Vertriebsteam: alle sehen die Zielliste und den Stand je Unternehmen.',
    firstStep: 'Fülle die Notiz „Auswahl der Wunschkunden“ aus und lege die ersten zehn Unternehmen als Karten an.',
    flow: ['Auswählen', 'Recherchieren', 'Erster Kontakt', 'Nachfassen', 'Termin', 'Übergabe'],
    roles: [{ key: 'vertrieb', name: 'Vertrieb' }],
    anchors: [{ key: 'start', name: 'Start der Ansprache' }],
    statuses: [
      { name: 'Ausgewählt', category: 'open' },
      { name: 'Recherchiert', category: 'active' },
      { name: 'Im Kontakt', category: 'active' },
      { name: 'Termin vereinbart', category: 'active' },
      { name: 'Abgeschlossen', category: 'done' },
    ],
    labels: [
      { key: 'top', name: 'Top-Wunschkunde', color: 'violet' },
      { key: 'reaktion', name: 'Hat reagiert', color: 'green' },
    ],
    fields: [
      {
        key: 'kontaktpunkt',
        name: 'Letzter Kontaktpunkt',
        kind: 'select',
        options: [
          { id: 'k1', name: '1 – Brief oder Paket', color: 'blue' },
          { id: 'k2', name: '2 – Anruf', color: 'teal' },
          { id: 'k3', name: '3 – Netzwerk', color: 'amber' },
          { id: 'k4', name: '4 – Letzter Versuch', color: 'orange' },
        ],
      },
      { key: 'anlass', name: 'Anlass', kind: 'text' },
      NEXT,
      RESULT,
    ],
    views: [
      { key: 'v-top', name: 'Top-Wunschkunden', filters: { label: 'top', done: false } },
      { key: 'v-reaktion', name: 'Haben reagiert', filters: { label: 'reaktion', done: false } },
      ...RESULT_VIEWS,
    ],
    lists: [
      { key: 'ziele', name: 'Wunschkunden' },
      { key: 'kampagne', name: 'Ablauf der Ansprache' },
    ],
    folders: [{ key: 'material', name: 'Anschreiben und Unterlagen' }],
    tasks: [
      {
        key: 'beispiel',
        title: 'Firma – Anlass (Beispielkarte, gleich überschreiben)',
        list: 'ziele',
        role: 'vertrieb',
        labels: ['top'],
        description: 'Eine Karte je Unternehmen. Ansprechperson unter Personen anlegen und verknüpfen, Anlass notieren (neue Leitung, Wachstum, Ausschreibung …), nach jedem Kontaktpunkt das Feld „Letzter Kontaktpunkt“ und „Nächster Kontakt“ setzen.',
        checklist: ['Richtige Ansprechperson gefunden', 'Anlass notiert', 'Kontaktpunkt 1', 'Kontaktpunkt 2', 'Kontaktpunkt 3', 'Kontaktpunkt 4'],
      },
      { key: 'auswahl', title: 'Wunschkunden auswählen: zehn bis dreißig Unternehmen', list: 'kampagne', role: 'vertrieb', due: d('start')(-14), milestone: true },
      { key: 'recherche', title: 'Je Unternehmen Ansprechperson und Anlass recherchieren', list: 'kampagne', role: 'vertrieb', dependsOn: ['auswahl'], due: d('start')(-5) },
      { key: 'anschreiben', title: 'Anschreiben und Gesprächseinstieg je Branche vorbereiten', list: 'kampagne', role: 'vertrieb', dependsOn: ['auswahl'], due: d('start')(-3) },
      { key: 'welle1', title: 'Kontaktpunkt 1: Brief oder kleines Paket verschicken', list: 'kampagne', role: 'vertrieb', dependsOn: ['recherche', 'anschreiben'], due: d('start')(0) },
      { key: 'welle2', title: 'Kontaktpunkt 2: Anrufen, Bezug auf den Brief', list: 'kampagne', role: 'vertrieb', dependsOn: ['welle1'], due: d('start')(7) },
      { key: 'welle3', title: 'Kontaktpunkt 3: Über Netzwerk oder Veranstaltung Kontakt aufnehmen', list: 'kampagne', role: 'vertrieb', dependsOn: ['welle2'], due: d('start')(14) },
      { key: 'welle4', title: 'Kontaktpunkt 4: Letzter, freundlicher Versuch', list: 'kampagne', role: 'vertrieb', dependsOn: ['welle3'], due: d('start')(28) },
      { key: 'auswerten', title: 'Ansprache auswerten: Reaktionen, Termine, was wirkte', list: 'kampagne', role: 'vertrieb', dependsOn: ['welle4'], due: d('start')(42), milestone: true },
    ],
    pages: [
      {
        key: 'auswahl-n',
        title: 'Auswahl der Wunschkunden',
        body: '# Auswahl der Wunschkunden\n\n## Kriterien\n- Branche und Größe\n- Region\n- Woran erkennen wir Bedarf (Anlass)?\n\n## Woher kommen die Namen?\n- Branchenverzeichnisse, Verbände, Messekataloge\n- Bestehende Kunden: Wer ist ähnlich?\n- Netzwerk: Wen kennen wir über drei Ecken?\n\n## Grenze\n- Lieber 20 gut recherchierte als 200 beliebige Unternehmen',
      },
      {
        key: 'kontaktpunkte',
        title: 'Die vier Kontaktpunkte',
        body: '# Die vier Kontaktpunkte\n\n1. **Brief oder kleines Paket** – persönlich, mit konkretem Bezug zum Anlass\n2. **Anruf** nach etwa einer Woche – „Ich hatte Ihnen geschrieben, weil …“\n3. **Netzwerk** – gemeinsame Kontakte, Veranstaltung, berufliches Netzwerk\n4. **Letzter Versuch** – kurz und freundlich, Tür offen lassen\n\nNach einem klaren Nein: Ergebnis „Verloren“ oder „Später wieder“ und keine weiteren Kontaktpunkte.\n\n## Was erlaubt ist\n- Briefe sind in der Regel unproblematisch.\n- Werbliche Anrufe bei Unternehmen nur bei mutmaßlichem Interesse, werbliche E-Mails nur mit Einwilligung (§ 7 UWG). Vorher prüfen – kein Rechtsrat.',
      },
    ],
    links: [
      { from: { kind: 'page', key: 'auswahl-n' }, to: { kind: 'task', key: 'auswahl' }, origin: true },
      { from: { kind: 'page', key: 'kontaktpunkte' }, to: { kind: 'task', key: 'anschreiben' }, origin: true },
      { from: { kind: 'task', key: 'anschreiben' }, to: { kind: 'folder', key: 'material' } },
    ],
    goals: [{ key: 'termine', title: 'Termine mit Wunschkunden', criterion: 'Karten in „Termin vereinbart“ oder gewonnen', unit: 'Termine' }],
    pins: [{ kind: 'page', key: 'kontaktpunkte' }],
    modules: [
      {
        key: 'welle',
        name: 'Weitere Ansprache',
        summary: 'Eine neue Runde mit eigenem Startdatum – für die nächsten Wunschkunden.',
        repeatable: true,
        unit: 'Runde',
        instanceAnchors: [{ key: 'rundenstart', name: 'Start der Runde' }],
        tools: [],
        tasks: [
          { key: 'r-auswahl', title: 'Nächste Wunschkunden auswählen und recherchieren', list: 'kampagne', role: 'vertrieb', due: d('rundenstart')(-7) },
          { key: 'r-k1', title: 'Kontaktpunkt 1 verschicken', list: 'kampagne', role: 'vertrieb', dependsOn: ['r-auswahl'], due: d('rundenstart')(0) },
          { key: 'r-k2', title: 'Kontaktpunkt 2: anrufen', list: 'kampagne', role: 'vertrieb', dependsOn: ['r-k1'], due: d('rundenstart')(7) },
          { key: 'r-auswerten', title: 'Runde auswerten', list: 'kampagne', role: 'vertrieb', dependsOn: ['r-k2'], due: d('rundenstart')(35) },
        ],
      },
    ],
    capabilities: [{ key: 'goals', state: 'available', note: 'Termine mit Wunschkunden als Ziel.' }],
    manual: [
      'Briefe, Anrufe und Nachrichten macht ihr selbst; Werft hält fest, wer wann welchen Kontaktpunkt bekommen hat.',
      'Gewonnene Gespräche übernehmt ihr in die Pipeline, z. B. mit der Vorlage „Vertrieb: Vom Lead zum Auftrag“.',
    ],
    acceptance: 'Jedes Unternehmen der Liste hat alle Kontaktpunkte bekommen oder ein klares Ergebnis.',
  },
];
