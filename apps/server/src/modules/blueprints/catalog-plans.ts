/**
 * ADR 0353: second pass over the catalog (0.355.0) – what templates bring now that run sheets, guest lists, material
 * lists, project places and on-site protocols exist. Merged into the templates in catalog.ts (tools are added, events
 * appended, tasks and pages patched by key); every touched template gets a new content version with a change note.
 */
type Anchor = { anchor: string; offset: number; unit: 'days' };
const at = (anchor: string, offset = 0): Anchor => ({ anchor, offset, unit: 'days' });

type Row = { kind?: 'item' | 'section'; title: string; minutes?: number; fixed?: string; who?: string; place?: string; cue?: string; extra?: Record<string, string> };
const sec = (title: string): Row => ({ kind: 'section', title });
const item = (title: string, minutes: number, more: Omit<Row, 'title' | 'minutes' | 'kind'> = {}): Row => ({ title, minutes, ...more });
type Mat = { name: string; qty: number; group?: string; supplier?: string; note?: string };
const m = (name: string, qty: number, group = '', supplier = ''): Mat => ({ name, qty, group, supplier });

const protocol = (name: string) => `Mit „Protokoll vor Ort“ festhalten: in der Ablage „Neue Datei → Protokoll vor Ort …“, Vorlage „${name}“ – Punkte bewerten, Fotos aufnehmen, auf dem Gerät unterschreiben; Mängel werden auf Wunsch gleich Aufgaben.`;
const MENUS = ['Fleisch', 'Fisch', 'Vegetarisch', 'Vegan', 'Kinder'];
const GUESTS = 'Zusagen, Menüwahl und Begleitpersonen stehen in der Gästeliste am Termin (Teilnahme → Gästeliste & Sitzplan); Gäste sind Kontakte im Werkzeug „Personen“.';

export interface CatalogPlan {
  tools?: string[];
  site?: string;
  events?: { key: string; title: string; start: Anchor; startTime?: string; endTime?: string; location?: string }[];
  runSheets?: { key: string; title: string; event: string; start?: string; dayOffset?: number; fromEnd?: boolean; columns?: string[]; rows: Row[] }[];
  materialLists?: { key: string; title: string; event?: string; rows: Mat[] }[];
  guestLists?: { event: string; choiceLabel?: string; options?: string[]; fields?: { name: string; kind: 'check' | 'text' }[]; tables?: { name: string; seats: number; shape?: 'round' | 'long'; note?: string }[] }[];
  tasks?: Record<string, { title?: string; description?: string }>;
  pages?: Record<string, { title?: string; body?: string }>;
  firstStep?: string;
  summary?: string;
  manual?: string[];
  /** further modules (e.g. repeatable „Weitere …“) */
  modules?: unknown[];
  changes: string;
}

const wedding = (event: string): CatalogPlan['runSheets'] => [
  {
    key: 'hochzeitstag',
    title: 'Ablauf am Hochzeitstag',
    event,
    start: '09:00',
    columns: ['Foto und Video'],
    rows: [
      sec('Vorbereitung'),
      item('Ankunft Koordination, Location prüfen', 60, { who: 'Koordination' }),
      item('Getting Ready, Hair und Make-up', 150, { fixed: '10:00', who: 'Styling', extra: { 'Foto und Video': 'Details, Kleid, Ringe' } }),
      item('Floristik übergibt Sträuße und Anstecker', 15, { fixed: '12:30', who: 'Floristik' }),
      item('First Look oder Weg zur Trauung', 60, { extra: { 'Foto und Video': 'First Look' } }),
      sec('Trauung'),
      item('Trauung', 60, { fixed: '14:00', who: 'Trauredner, Musik', cue: 'Gäste bitte Platz nehmen, Handys weg' }),
      item('Sektempfang und Gratulation', 60, { who: 'Service', extra: { 'Foto und Video': 'Gruppenfotos' } }),
      item('Paarshooting', 60, { who: 'Foto' }),
      sec('Feier'),
      item('Gäste zum Dinner', 30, { fixed: '17:30', who: 'Koordination', cue: 'Bitte zum Dinner – Tischplan am Eingang' }),
      item('Dinner mit Reden zwischen den Gängen', 210, { fixed: '18:00', who: 'Catering, Service' }),
      item('Tortenanschnitt', 30, { fixed: '21:30', who: 'Konditorei' }),
      item('Eröffnungstanz', 10, { fixed: '22:00', who: 'DJ oder Band' }),
      item('Party', 120, { who: 'DJ oder Band' }),
      item('Mitternachtssnack', 20, { fixed: '00:00', who: 'Catering' }),
    ],
  },
];

/** standard agenda of a board meeting (ADR 0355) */
const AGENDA: Row[] = [
  item('Begrüßung und Beschlussfähigkeit', 5, { who: 'Vorsitz' }),
  item('Protokoll der letzten Sitzung', 5, { who: 'Geschäftsstelle' }),
  item('Offene Beschlüsse und ihr Stand', 15, { who: 'Geschäftsstelle' }),
  item('Finanzen', 15, { who: 'Schatzmeisterei' }),
  item('Schwerpunktthema', 45, { who: 'Vorsitz' }),
  item('Berichte aus Geschäftsstelle und Gremien', 20),
  item('Termine', 5),
  item('Verschiedenes', 10),
];

export const PLANS: Record<string, CatalogPlan> = {
  /* ---------------- Feste, Tage, Veranstaltungen ---------------- */
  T07: {
    tools: ['events'],
    events: [{ key: 'fest', title: 'Fest', start: at('festtag'), startTime: '14:00', endTime: '22:00' }],
    runSheets: [
      {
        key: 'festtag',
        title: 'Ablauf am Festtag',
        event: 'fest',
        start: '10:00',
        rows: [
          sec('Aufbau'),
          item('Zelte, Bänke und Tische aufbauen', 120, { who: 'Aufbauteam' }),
          item('Strom, Technik und Kühlung prüfen', 45, { who: 'Technik' }),
          item('Kasse, Getränke und Essen vorbereiten', 60, { who: 'Getränke, Küche' }),
          item('Kurze Einweisung der Helfenden', 15, { who: 'Leitung', cue: 'Treffpunkt, Schichten, Notfallnummer' }),
          sec('Fest'),
          item('Begrüßung', 15, { fixed: '14:00', who: 'Vorstand' }),
          item('Kinderprogramm und Kaffee', 165, { who: 'Programmteam' }),
          item('Grill und Getränke am Abend', 120, { fixed: '17:00', who: 'Grillteam' }),
          item('Musik', 180, { fixed: '19:00', who: 'Band oder DJ' }),
          sec('Abbau'),
          item('Abbau und Aufräumen', 120, { fixed: '22:00', who: 'Alle' }),
        ],
      },
    ],
    materialLists: [
      {
        key: 'festmaterial',
        title: 'Festmaterial',
        event: 'fest',
        rows: [m('Bierzeltgarnituren', 20, 'Möbel'), m('Pavillons', 4, 'Möbel'), m('Kabeltrommeln', 4, 'Technik'), m('Kühlschrank oder Kühlwagen', 1, 'Technik'), m('Kasse mit Wechselgeld', 2, 'Kasse'), m('Erste-Hilfe-Kasten', 2, 'Sicherheit'), m('Mülltonnen', 4, 'Entsorgung'), m('Müllsäcke', 50, 'Entsorgung')],
      },
    ],
    pages: { ablauf: { body: '# Ablauf am Festtag\n\nZeiten stehen im Ablaufplan am Termin „Fest“, das Material in der Materialliste – hier nur, was Helfende wissen müssen.\n\n## Wichtig für Helfende\n- Treffpunkt\n- Ansprechperson vor Ort\n- Notfallnummer' } },
    changes: 'Neu: Termin „Fest“ mit Ablaufplan und Materialliste (Aufbau, Programm, Abbau).',
  },
  T08: {
    runSheets: [
      {
        key: 'aufbau',
        title: 'Aufbau und Techniktest',
        event: 'aufbau-termin',
        start: '08:00',
        rows: [item('Anlieferung und Halleneinfahrt', 60, { who: 'Logistik', cue: 'Einfahrtsgenehmigung bereithalten' }), item('Standbau', 180, { who: 'Messebau' }), item('Technik und Bildschirme', 60, { who: 'Technik' }), item('Grafik, Deko und Prospekte', 60, { who: 'Marketing' }), item('Techniktest und Standabnahme', 30, { who: 'Projektleitung' })],
      },
    ],
    materialLists: [
      {
        key: 'messematerial',
        title: 'Messematerial',
        event: 'messe-termin',
        rows: [m('Rückwand und Standgrafik', 1, 'Stand'), m('Theke', 1, 'Stand'), m('Bildschirm mit Halterung', 1, 'Technik'), m('Mehrfachsteckdosen', 3, 'Technik'), m('Prospekte', 500, 'Werbemittel'), m('Give-aways', 300, 'Werbemittel'), m('Visitenkarten', 200, 'Werbemittel'), m('Kaffeemaschine', 1, 'Bewirtung')],
      },
    ],
    changes: 'Neu: Ablaufplan für den Aufbautag und Materialliste für die Messe.',
  },
  T09: {
    runSheets: [
      {
        key: 'tagung',
        title: 'Ablauf Tagungstag',
        event: 'eroeffnung',
        start: '08:00',
        columns: ['Technik'],
        rows: [
          item('Einlass und Registrierung', 60, { who: 'Empfang', place: 'Foyer' }),
          item('Eröffnung und Grußworte', 45, { fixed: '09:00', who: 'Veranstalter', extra: { Technik: 'Rednerpult, Folien' } }),
          item('Sitzungen parallel', 90, { fixed: '10:00', extra: { Technik: 'Mikrofone in allen Räumen' } }),
          item('Mittagspause', 60, { who: 'Catering' }),
          item('Sitzungen am Nachmittag', 90),
          item('Kaffeepause', 30, { who: 'Catering' }),
          item('Abschluss und Ausblick', 30, { who: 'Veranstalter' }),
        ],
      },
    ],
    guestLists: [{ event: 'eroeffnung', choiceLabel: 'Workshop', options: ['Workshop A', 'Workshop B'], fields: [{ name: 'Barrierefreier Platz', kind: 'check' }, { name: 'Dolmetschung', kind: 'text' }] }],
    changes: 'Neu: Ablaufplan für den Tagungstag; Gästeliste mit Workshopwahl, barrierefreiem Platz und Dolmetschung.',
  },
  T10: {
    tools: ['events'],
    events: [{ key: 'aktion', title: 'Aktionstag', start: at('aktionstag'), startTime: '10:00', endTime: '17:00' }],
    runSheets: [
      {
        key: 'aktionstag',
        title: 'Ablauf Aktionstag',
        event: 'aktion',
        start: '07:30',
        rows: [item('Aufbau der Stationen', 120, { who: 'Aufbauteam' }), item('Sicherheitsrundgang', 30, { who: 'Leitung', cue: 'Fluchtwege, Erste Hilfe, Feuerlöscher' }), item('Öffnung', 420, { fixed: '10:00', who: 'Alle Stationen' }), item('Abbau', 120, { fixed: '17:00', who: 'Alle' })],
      },
    ],
    materialLists: [
      {
        key: 'stationen',
        title: 'Material für die Stationen',
        event: 'aktion',
        rows: [m('Pavillons', 6, 'Stationen'), m('Tische', 12, 'Stationen'), m('Beschilderung', 20, 'Stationen'), m('Funkgeräte', 6, 'Sicherheit'), m('Warnwesten', 10, 'Sicherheit'), m('Erste-Hilfe-Kasten', 2, 'Sicherheit'), m('Feuerlöscher', 2, 'Sicherheit'), m('Absperrband', 2, 'Sicherheit')],
      },
    ],
    changes: 'Neu: Termin „Aktionstag“ mit Ablaufplan und Materialliste für die Stationen.',
  },
  T13: {
    tools: ['resources'],
    site: 'Veranstaltungsort',
    runSheets: [
      {
        key: 'workshop',
        title: 'Ablauf Workshop',
        event: 'workshop-termin',
        rows: [item('Ankommen', 15), item('Einstieg und Erwartungen', 30), item('Lernabschnitt 1', 75), item('Pause', 15), item('Lernabschnitt 2', 60), item('Mittagspause', 60, { fixed: '12:30' }), item('Lernabschnitt 3', 90), item('Pause', 15), item('Abschluss und Feedback', 30)],
      },
    ],
    materialLists: [{ key: 'workshop-material', title: 'Materialliste', event: 'workshop-termin', rows: [m('Moderationskoffer', 1), m('Flipchart mit Papier', 2), m('Beamer und Adapter', 1), m('Namensschilder', 20), m('Stifte', 20), m('Feedbackbögen', 20)] }],
    tasks: { materialliste: { description: 'Die Materialliste hängt am Workshop-Termin (Einsätze → Material).' } },
    changes: 'Neu: Ablaufplan und Materialliste am Workshop-Termin.',
  },
  T34: {
    runSheets: [
      {
        key: 'vernissage',
        title: 'Ablauf Eröffnung',
        event: 'eroeffnung-termin',
        rows: [item('Einlass und Getränke', 30, { who: 'Service' }), item('Begrüßung', 10, { who: 'Gastgeber' }), item('Einführung in die Ausstellung', 15, { who: 'Kuratorin' }), item('Rundgang und Gespräche', 60), item('Ausklang', 5)],
      },
    ],
    materialLists: [{ key: 'ausstellung', title: 'Ausstellungsmaterial', event: 'aufbau-termin', rows: [m('Sockel', 6, 'Präsentation'), m('Vitrinen', 2, 'Präsentation'), m('Strahler', 12, 'Licht'), m('Objektbeschriftungen', 30, 'Grafik'), m('Werkzeugkoffer', 1, 'Aufbau'), m('Hängesystem', 1, 'Aufbau')] }],
    changes: 'Neu: Ablaufplan für die Eröffnung und Materialliste für den Aufbau.',
  },
  T61: {
    runSheets: [
      {
        key: 'feierstunde',
        title: 'Feierstunde – Regie',
        event: 'feierstunde',
        columns: ['Ton und Licht', 'Folie'],
        rows: [
          item('Musik zum Einlass', 5, { who: 'Technik', extra: { 'Folie': 'Titelfolie mit Logos' } }),
          item('Begrüßung durch die Patenschaft', 10, { who: 'Patenschaft' }),
          item('Grußworte – kurz oder als Interview', 15, { who: 'Moderation' }),
          item('Einleitung der Preisverleihung', 5, { who: 'Wettbewerbsleitung' }),
          item('Ehrungen je Fachgebiet', 50, { who: 'Moderation, Jury', cue: 'Teilnehmende des Fachgebiets geschlossen auf die Bühne', extra: { 'Folie': 'Je Fachgebiet: Projekte und Platzierte' } }),
          item('Showact', 8, { extra: { 'Ton und Licht': 'Bühne frei, Leinwand' } }),
          item('Schulpreise und Betreuendenpreise', 10, { who: 'Patenschaft' }),
          item('Ehrung der Jury', 5, { who: 'Wettbewerbsleitung' }),
          item('Verabschiedung und Musik', 7, { who: 'Moderation' }),
        ],
      },
    ],
    guestLists: [{ event: 'feierstunde', choiceLabel: 'Gruppe', options: ['Teilnehmende', 'Betreuende', 'Ehrengäste', 'Jury', 'Presse'], fields: [{ name: 'Barrierefreier Platz', kind: 'check' }] }],
    pages: { 'feierstunde-notiz': { body: '# Feierstunde – bewährt und vermeiden\n\nAblauf und Regie stehen im Ablaufplan am Termin „Feierstunde mit Preisverleihung“, Ehrengäste in der Gästeliste.\n\n## Bewährt\n- Schulpreise früh, solange Ehrengäste noch da sind\n- Betreuende zusammen mit ihrem Projekt ehren\n- Teilnehmergeschenk auf der Bühne zeigen und beim Abgang mitgeben\n- Aufgang üben, Abgang seitlich\n- Fotobox neben dem Saal\n- Siegerfoto vor einer Rückwand mit den Logos der Patenschaft\n\n## Vermeiden\n- Rückblickfilm, Countdown und Einmarsch gleichzeitig\n- Lange Dankesrunden\n- Aufstellung der Teilnehmenden im engen Backstage – besser im Foyer\n- Zu wenig Essen beim Empfang\n\n## Am Morgen\n[ ] Probe Wettbewerbsleitung und Moderation\n[ ] Probe Showact\n[ ] Durchgang mit der Veranstaltungstechnik anhand der Folien\n[ ] Finaler Folienabgleich mit der Moderation\n[ ] Stellprobe mit den Teilnehmenden' } },
    tasks: { gaesteliste: { description: 'Schirmherrschaft, Ministerien, Kommune, Schulämter, Partner und Presse als Kontakte anlegen und am Termin „Feierstunde“ anmelden – die Gästeliste zählt Gruppen und barrierefreie Plätze.' } },
    changes: 'Neu: Regie der Feierstunde als Ablaufplan mit Spalten für Ton/Licht und Folie; Gästeliste der Feierstunde nach Gruppen.',
  },
  T62: {
    runSheets: [
      {
        key: 'feierstunde',
        title: 'Feierstunde',
        event: 'feierstunde',
        rows: [item('Musik', 5), item('Begrüßung', 10, { who: 'Patenschaft' }), item('Preisverleihung je Fachgebiet', 70, { who: 'Moderation, Jury', cue: 'Platzierte mit Foto, übrige mit Titel' }), item('Sonderpreise und Betreuende', 15), item('Verabschiedung', 10, { cue: 'Feedback per QR-Code' })],
      },
    ],
    changes: 'Neu: Ablaufplan für die Feierstunde.',
  },
  T63: {
    runSheets: [
      {
        key: 'tagesordnung',
        title: 'Tagesordnung mit Zeiten',
        event: 'mv-termin',
        rows: [
          item('Begrüßung, ordnungsgemäße Einladung, Beschlussfähigkeit', 10, { who: 'Vorsitz' }),
          item('Wahl der Protokollführung, Genehmigung der Tagesordnung', 5, { who: 'Vorsitz' }),
          item('Bericht des Vorstands', 20, { who: 'Vorstand' }),
          item('Kassenbericht und Bericht der Kassenprüfung', 15, { who: 'Kasse, Kassenprüfung' }),
          item('Entlastung des Vorstands', 5, { who: 'Versammlungsleitung' }),
          item('Wahlen', 30, { who: 'Wahlleitung' }),
          item('Haushaltsplan und Beiträge', 15, { who: 'Kasse' }),
          item('Anträge', 30),
          item('Verschiedenes', 20),
        ],
      },
    ],
    changes: 'Neu: Tagesordnung als Ablaufplan mit Zeiten am Termin – im Live-Modus sieht die Versammlungsleitung den Verzug.',
  },
  T98: {
    runSheets: [
      {
        key: 'tagesordnung',
        title: 'Tagesordnung mit Zeiten',
        event: 'versammlung-t',
        rows: [
          item('Begrüßung und Beschlussfähigkeit', 10, { who: 'Verwaltung' }),
          item('Bericht der Verwaltung', 20, { who: 'Verwaltung' }),
          item('Bericht des Beirats', 10, { who: 'Beirat' }),
          item('Beschluss Jahresabrechnung (Nachschüsse und Anpassungen)', 20),
          item('Beschluss Wirtschaftsplan', 15),
          item('Entlastung', 5),
          item('Maßnahmen am Gemeinschaftseigentum', 40),
          item('Anträge von Eigentümern', 30),
          item('Verschiedenes (ohne Beschluss)', 15),
        ],
      },
    ],
    changes: 'Neu: Tagesordnung als Ablaufplan mit Zeiten am Termin.',
  },
  T112: {
    tools: ['people'],
    runSheets: [{ key: 'eroeffnung', title: 'Ablauf Eröffnung', event: 'eroeffnung-e', start: '18:00', rows: [item('Einlass und Aperitif', 30, { who: 'Service' }), item('Begrüßung', 10, { who: 'Inhaber' }), item('Fingerfood und Führung durch Küche und Haus', 90, { who: 'Küche, Service' }), item('Musik und Bar', 120, { who: 'Bar' })] }],
    guestLists: [{ event: 'eroeffnung-e', choiceLabel: 'Gruppe', options: ['Presse', 'Partner und Lieferanten', 'Nachbarschaft', 'Stammgäste'] }],
    changes: 'Neu: Ablaufplan und Gästeliste für die Eröffnung.',
  },

  /* ---------------- Mehrtägige Programme: ein Plan je Tag (ADR 0354) ---------------- */
  T11: {
    runSheets: [
      {
        key: 'anreise',
        title: 'Anreisetag',
        event: 'freizeit-termin',
        start: '13:00',
        rows: [item('Treffpunkt und Abfahrt', 30, { who: 'Leitung', cue: 'Anwesenheit prüfen, Medikamente und Notfallinfos einsammeln' }), item('Fahrt', 120, { who: 'Fahrdienst' }), item('Ankunft, Zimmer beziehen', 60, { who: 'Betreuende' }), item('Kennenlernspiele und Regeln', 60, { who: 'Betreuende' }), item('Abendessen', 60, { fixed: '18:00' }), item('Abendrunde', 60, { who: 'Leitung' }), item('Nachtruhe', 0, { fixed: '22:00' })],
      },
      {
        key: 'programmtag',
        title: 'Programmtag (Vorlage für jeden Tag)',
        event: 'freizeit-termin',
        dayOffset: 1,
        start: '07:30',
        rows: [item('Wecken', 30, { who: 'Betreuende' }), item('Frühstück', 60), item('Programm am Vormittag', 150, { who: 'Programmteam' }), item('Mittagessen und Pause', 90, { fixed: '12:30' }), item('Programm am Nachmittag', 180, { who: 'Programmteam' }), item('Abendessen', 60, { fixed: '18:00' }), item('Abendprogramm', 90, { who: 'Betreuende' }), item('Nachtruhe', 0, { fixed: '22:00' })],
      },
      {
        key: 'abreise',
        title: 'Abreisetag',
        event: 'freizeit-termin',
        fromEnd: true,
        start: '07:30',
        rows: [item('Wecken und Packen', 60, { who: 'Betreuende' }), item('Frühstück', 45), item('Zimmer räumen und abnehmen', 45, { who: 'Betreuende', cue: 'Fundsachen sammeln' }), item('Abschlussrunde', 30, { who: 'Leitung' }), item('Abfahrt', 120, { who: 'Fahrdienst' }), item('Übergabe an die Eltern', 30, { who: 'Leitung', cue: 'Medikamente und Fundsachen zurückgeben' })],
      },
    ],
    tasks: { programm: { description: 'Je Tag ein Ablaufplan am Termin „Freizeit“: Anreisetag, ein Programmtag als Vorlage (für weitere Tage kopieren oder anpassen) und Abreisetag – mit Link für Betreuende ohne Konto.' } },
    pages: { tagesablauf: { title: 'Dienste und Hinweise', body: '# Dienste und Hinweise\n\nDie Tage stehen als Ablaufpläne am Termin „Freizeit“ (Anreise, Programmtag, Abreise).\n\n## Dienste\nSiehe Werkzeug „Einsätze“.\n\n## Nachtruhe und Aufsicht\n- Wer hat Nachtdienst?' } },
    changes: 'Neu: Ablaufpläne für Anreisetag, Programmtag und Abreisetag – sie bleiben auf ihrem Tag, wenn sich An- oder Abreise ändert.',
  },
  T16: {
    runSheets: [
      {
        key: 'hinfahrt',
        title: 'Hinfahrt und erster Tag',
        event: 'fahrt-termin',
        start: '07:30',
        rows: [item('Treffpunkt, Anwesenheit und Ausweise prüfen', 30, { who: 'Fahrtleitung' }), item('Abfahrt', 0, { fixed: '08:00' }), item('Fahrt', 180, { who: 'Fahrtleitung' }), item('Ankunft und Einchecken', 60), item('Erster Programmpunkt', 120, { who: 'Fahrtleitung' }), item('Abendessen und Tagesrunde', 90, { fixed: '18:30' })],
      },
      {
        key: 'programmtag',
        title: 'Programmtag',
        event: 'fahrt-termin',
        dayOffset: 1,
        start: '08:00',
        rows: [item('Frühstück', 60), item('Programm am Vormittag', 150), item('Mittagessen', 60, { fixed: '12:30' }), item('Programm am Nachmittag', 180), item('Freie Zeit in Gruppen', 90, { cue: 'Treffpunkt und Uhrzeit ansagen' }), item('Abendessen', 60, { fixed: '19:00' })],
      },
      {
        key: 'rueckfahrt',
        title: 'Rückfahrt',
        event: 'fahrt-termin',
        fromEnd: true,
        start: '08:00',
        rows: [item('Frühstück und Auschecken', 90), item('Letzter Programmpunkt', 120), item('Abfahrt', 180, { who: 'Fahrtleitung', cue: 'Anwesenheit prüfen' }), item('Ankunft und Übergabe', 30, { who: 'Fahrtleitung', cue: 'Eltern bei Verspätung informieren' })],
      },
    ],
    tasks: { packliste: { description: 'Die Tage stehen als Ablaufpläne am Termin „Fahrt“ – als PDF oder Link weitergeben.' } },
    pages: { ablauf: { title: 'Treffpunkt und Notfall', body: '# Treffpunkt und Notfall\n\nFahrplan und Programm stehen als Ablaufpläne am Termin „Fahrt“ (Hinfahrt, Programmtag, Rückfahrt).\n\n## Treffpunkt\n\n## Notfall\nAnsprechperson der Fahrtleitung.' } },
    changes: 'Neu: Ablaufpläne für Hinfahrt, Programmtag und Rückfahrt – sie bleiben auf ihrem Tag, wenn sich Abfahrt oder Rückkehr ändern.',
  },
  T64: {
    runSheets: [
      {
        key: 'erster-tag',
        title: 'Erster Kurstag',
        event: 'kurswoche',
        start: '08:30',
        rows: [item('Ankommen, Anwesenheit, Namensschilder', 30, { who: 'Betreuende', cue: 'Abholberechtigungen und Notfallnummern prüfen' }), item('Begrüßung und Regeln', 30, { who: 'Leitung' }), item('Kennenlernen im Kurs', 45, { who: 'Kursleitung' }), item('Kursblock 1', 90, { who: 'Kursleitung' }), item('Mittagessen und Pause', 60, { fixed: '12:30' }), item('Kursblock 2', 120, { who: 'Kursleitung' }), item('Abschluss und Abholung', 30, { who: 'Betreuende' })],
      },
      {
        key: 'kurstag',
        title: 'Kurstag (Vorlage für jeden Tag)',
        event: 'kurswoche',
        dayOffset: 1,
        start: '09:00',
        rows: [item('Ankommen', 15, { who: 'Betreuende' }), item('Kursblock 1', 120, { who: 'Kursleitung' }), item('Pause', 15), item('Kursblock 2', 60, { who: 'Kursleitung' }), item('Mittagessen und Pause', 60, { fixed: '12:30' }), item('Kursblock 3', 120, { who: 'Kursleitung' }), item('Abschluss und Abholung', 30, { who: 'Betreuende' })],
      },
      {
        key: 'abschluss',
        title: 'Abschlusstag mit Präsentation',
        event: 'kurswoche',
        fromEnd: true,
        start: '09:00',
        rows: [item('Ankommen', 15), item('Präsentation vorbereiten', 150, { who: 'Kursleitung' }), item('Mittagessen', 45, { fixed: '12:00' }), item('Präsentation für Eltern und Gäste', 60, { fixed: '13:00', who: 'Kurse', cue: 'Eltern begrüßen, Fotos nur mit Einwilligung' }), item('Bescheinigungen und Abschied', 30, { who: 'Leitung' })],
      },
    ],
    pages: { 'angebot-notiz': { body: '# Kursangebot\n\n## Je Kurs\n- Titel und Kurzbeschreibung\n- Altersgruppe\n- Plätze und Mindestzahl\n- Kursleitung\n- Raum und Geräte\n- Material\n\nDie Tage stehen als Ablaufpläne an der Kurswoche (erster Tag, Kurstag, Abschlusstag mit Präsentation).' } },
    tasks: { durchfuehren: { description: 'Je Tag ein Ablaufplan an der Kurswoche – mit Link für Kursleitende ohne Konto.' } },
    changes: 'Neu: Ablaufpläne für den ersten Kurstag, einen Kurstag und den Abschlusstag mit Präsentation.',
  },

  /* ---------------- Gremien: Sitzungen nach Bedarf ergänzen ---------------- */
  T69: {
    summary: 'Vier Vorstandssitzungen und eine Klausur im Jahreslauf – weitere Sitzungen je nach Rhythmus ergänzbar, mit festen Themen je Quartal, Tagesordnung mit Zeiten, Beschlussliste und Bezug zur Mitgliederversammlung.',
    runSheets: [1, 2, 3, 4].map((n) => ({ key: `to-${n}`, title: `Tagesordnung Sitzung ${n}`, event: `sitzung-${n}`, rows: AGENDA })),
    modules: [
      {
        key: 'weitere-sitzung',
        name: 'Weitere Vorstandssitzung',
        summary: 'Termin, Vorbereitung, Tagesordnung mit Zeiten und Protokoll für eine zusätzliche Sitzung – je Sitzung einmal ergänzen, mit eigenem Datum (z. B. für sechs Sitzungen im Jahr zweimal).',
        repeatable: true,
        unit: 'Sitzung',
        instanceAnchors: [{ key: 'sitzungstag', name: 'Sitzungstag' }],
        events: [{ key: 'sitzung-x', title: 'Vorstandssitzung', start: at('sitzungstag'), startTime: '17:00', endTime: '19:30', area: 'vorstand' }],
        tasks: [
          { key: 'sx-vorbereiten', title: 'Sitzung vorbereiten: Tagesordnung und Unterlagen', list: 'sitzungen', role: 'geschaeftsstelle', bind: 'sitzung-x', due: at('sitzungstag', -7), checklist: ['Offene Beschlüsse', 'Finanzstand', 'Themen und Anträge', 'Unterlagen eine Woche vorher versenden'] },
          { key: 'sx-protokoll', title: 'Protokoll versenden und Beschlüsse als Aufgaben anlegen', list: 'beschluesse', role: 'geschaeftsstelle', due: at('sitzungstag', 7), description: 'Jeder Beschluss als Aufgabe mit Label „Beschluss“ und Zuständigkeit.' },
        ],
        runSheets: [{ key: 'to-x', title: 'Tagesordnung', event: 'sitzung-x', rows: AGENDA }],
      },
    ],
    manual: ['Sitzungstermine sind Vorschläge im Quartalsrhythmus – nach dem Festlegen einzeln verschieben.', 'Mehr Sitzungen: unter „Projektplan verwalten …“ den Baustein „Weitere Vorstandssitzung“ je Sitzung ergänzen. Weniger: Sitzung absagen und ihre Vorbereitung löschen.', 'Einzelne Sitzungen lassen sich zusätzlich mit „Vorstand und Gremienarbeit“ (T21) vorbereiten.'],
    changes: 'Neu: Baustein „Weitere Vorstandssitzung“ (mehrfach, mit eigenem Datum) für mehr als vier Sitzungen; jede Sitzung hat eine Tagesordnung mit Zeiten als Ablaufplan.',
  },

  /* ---------------- Hochzeit ---------------- */
  T88: {
    tools: ['people'],
    runSheets: wedding('tag-t'),
    guestLists: [{ event: 'tag-t', choiceLabel: 'Menü', options: MENUS, fields: [{ name: 'Übernachtung', kind: 'check' }] }],
    tasks: {
      gaeste: { description: 'Gäste als Kontakte im Werkzeug „Personen“ anlegen und am Termin „Hochzeit“ anmelden. ' + GUESTS },
      zusagen: { description: GUESTS },
      sitzplan: { description: 'Am Termin „Hochzeit“ unter Teilnahme → Gästeliste & Sitzplan Tische anlegen und Gäste per Ziehen setzen; die Zahlen je Menü gehen an das Catering.' },
    },
    pages: { tag: { body: '# Tagesablauf\n\nDer Ablauf steht als Ablaufplan am Termin „Hochzeit“ – mit Link für Dienstleister.\n\n## Ansprechperson am Tag\nDie Trauzeugen beantworten alle Fragen von Dienstleistern und Gästen.' } },
    changes: 'Neu: Ablaufplan für den Hochzeitstag und Gästeliste mit Menüwahl und Übernachtung.',
  },
  T89: {
    tools: ['people'],
    runSheets: wedding('hochzeit-t'),
    guestLists: [{ event: 'hochzeit-t', choiceLabel: 'Menü', options: MENUS, fields: [{ name: 'Übernachtung', kind: 'check' }, { name: 'Shuttle', kind: 'check' }] }],
    changes: 'Neu: Ablaufplan für den Hochzeitstag und Gästeliste mit Menüwahl, Übernachtung und Shuttle.',
  },
  T90: {
    tools: ['people'],
    runSheets: [
      {
        key: 'aufbautag',
        title: 'Aufbautag',
        event: 'aufbau-t',
        rows: [
          item('Zelt und Boden', 180, { who: 'Zeltbau' }),
          item('Strom und Licht', 120, { who: 'Technik' }),
          item('Möblierung stellen nach Tischplan', 120, { who: 'Möblierung' }),
          item('Tischwäsche, Geschirr und Deko', 150, { who: 'Deko, Catering' }),
          item('Tontest und Lichtstimmung', 60, { who: 'Ton und Licht' }),
          item('Abnahme mit Lead Planner', 30, { who: 'Lead Planner' }),
        ],
      },
      ...wedding('dinner')!,
      { key: 'abbau', title: 'Abbau und Rückgabe', event: 'abbau-termin', rows: [item('Persönliches, Geschenke und Deko des Paares sichern', 45, { who: 'Gästemanagement' }), item('Catering räumt ab', 90, { who: 'Catering' }), item('Mietmöbel zählen und zurückgeben', 120, { who: 'Möblierung' }), item('Technik abbauen', 120, { who: 'Ton und Licht' }), item('Zelt abbauen und Endabnahme', 150, { who: 'Zeltbau, Location' })] },
    ],
    guestLists: [{ event: 'dinner', choiceLabel: 'Menü', options: MENUS, fields: [{ name: 'Übernachtung', kind: 'check' }, { name: 'Shuttle', kind: 'check' }], tables: [{ name: 'Brauttisch', seats: 10, shape: 'long' }] }],
    materialLists: [
      {
        key: 'mietmaterial',
        title: 'Mietmöbel und Ausstattung',
        event: 'aufbau-t',
        rows: [m('Stühle', 120, 'Möbel', 'Möblierung'), m('Tische rund', 12, 'Möbel', 'Möblierung'), m('Tafeltische', 4, 'Möbel', 'Möblierung'), m('Stehtische mit Hussen', 10, 'Möbel', 'Möblierung'), m('Lounge-Sofas', 2, 'Möbel', 'Möblierung'), m('Tischwäsche', 16, 'Tischwäsche', 'Catering'), m('Gedecke', 120, 'Geschirr', 'Catering'), m('Gläser', 360, 'Geschirr', 'Catering'), m('Heizstrahler', 4, 'Technik', 'Technik')],
      },
    ],
    tasks: {
      regie: { title: 'Ablaufpläne für Aufbau, Hochzeitstag und Abbau ausarbeiten', description: 'Die drei Ablaufpläne hängen an den Terminen Aufbau, Dinner und Reden sowie Abbau – Gewerke über den Link für Dienstleister einbinden, Zeiten im Live-Modus halten.' },
      'regie-ok': { title: 'Ablaufpläne mit dem Paar durchgehen' },
      gaesteliste: { description: 'Gäste als Kontakte im Werkzeug „Personen“ anlegen und am Termin „Dinner und Reden“ anmelden. ' + GUESTS },
      sitzplan: { description: 'Am Termin „Dinner und Reden“ unter Gästeliste & Sitzplan Tische anlegen und Gäste setzen; die Zahlen je Menü stehen im Ablaufplan für das Catering.' },
      funk: { title: 'Funkgeräte ausgeben und Ablaufplan live führen' },
    },
    pages: { regieplan: { title: 'Funk und Regie', body: '# Funk und Regie\n\nDie Minutenregie steht in den Ablaufplänen an den Terminen Aufbau, Dinner und Abbau – mit Link für Dienstleister und Live-Modus.\n\n## Funkkanäle\n- Kanal 1 Leitung und Produktion\n- Kanal 2 Service und Catering' } },
    changes: 'Neu: Ablaufpläne für Aufbau, Hochzeitstag und Abbau, Gästeliste mit Menüs und Brauttisch, Materialliste für Mietmöbel und Ausstattung.',
  },
  T91: {
    runSheets: wedding('trauung'),
    pages: { 'ablauf-n': { title: 'Dienstleister und Ansprechperson', body: '# Dienstleister und Ansprechperson\n\nDer Ablauf steht als Ablaufplan am Termin „Trauung“ – mit Link für Dienstleister und Live-Modus.\n\n## Dienstleister\n- Gewerk – Ankunft – Ansprechperson – Telefon\n\n## Ansprechperson am Tag\nAlle Fragen an die Koordination, nicht an das Paar.' } },
    tasks: { verschicken: { title: 'Ablaufplan an alle Dienstleister geben und bestätigen lassen', description: 'Im Ablaufplan „Link für Dienstleister“ – jedes Gewerk sieht unter „Meine Zeilen“ seine Punkte.' } },
    firstStep: 'Trage den Hochzeitstag ein und passe den Ablaufplan am Termin „Trauung“ an.',
    changes: 'Neu: Tagesablauf als Ablaufplan mit Live-Modus und Link für Dienstleister.',
  },

  /* ---------------- Medien ---------------- */
  T85: {
    runSheets: [
      {
        key: 'aufzeichnung',
        title: 'Ablauf Aufzeichnung',
        event: 'aufzeichnung-t',
        columns: ['Kamera', 'Grafik', 'Ton'],
        rows: [
          sec('Vorbereitung'),
          item('Ankunft Gäste und Maske', 60, { who: 'Redaktion, Maske' }),
          item('Stellprobe', 45, { who: 'Regie' }),
          sec('Aufzeichnung'),
          item('Opener', 2, { extra: { Grafik: 'Titel' } }),
          item('Begrüßung', 3, { who: 'Moderation' }),
          item('Rubrik 1', 8),
          item('Einspieler', 3, { extra: { Ton: 'Zuspielung' } }),
          item('Gespräch mit Gast', 10, { who: 'Moderation, Gast', extra: { Grafik: 'Bauchbinde Gast' } }),
          item('Rubrik 2', 8),
          item('Abmoderation', 2, { who: 'Moderation', extra: { Grafik: 'Abspann' } }),
        ],
      },
    ],
    tasks: { ablauf: { title: 'Ablaufplan und Moderationstexte fertigstellen', description: 'Der Ablaufplan hängt an der Studioaufzeichnung – Spalten für Kamera, Grafik und Ton; Moderationstexte als Ansage.' } },
    pages: { ablaufplan: { title: 'Gäste und Hinweise', body: '# Gäste und Hinweise\n\nDer Sendeablauf steht im Ablaufplan an der Studioaufzeichnung.\n\n## Gäste\n- Name – Thema – Ankunft – Maske\n\n## Hinweise für Regie und Technik' } },
    firstStep: 'Trage Aufzeichnung und Sendetermin ein und passe den Ablaufplan an der Studioaufzeichnung an.',
    changes: 'Neu: Sendeablauf als Ablaufplan mit Spalten für Kamera, Grafik und Ton.',
  },
  T87: {
    runSheets: [
      {
        key: 'sendung',
        title: 'Regieplan',
        event: 'sendung',
        start: '17:30',
        columns: ['Quelle', 'Grafik', 'Ton'],
        rows: [
          item('Pausenbild und Countdown', 30, { extra: { Quelle: 'Pausenbild' } }),
          item('Opener', 2, { fixed: '18:00', extra: { Grafik: 'Opener' } }),
          item('Begrüßung', 5, { who: 'Moderation', extra: { Quelle: 'Kamera 1' } }),
          item('Beitrag 1', 20, { extra: { Quelle: 'Präsentation' } }),
          item('Zugeschalteter Gast', 15, { extra: { Quelle: 'Remote', Ton: 'Rückkanal prüfen' } }),
          item('Fragen aus dem Chat', 15, { who: 'Moderation' }),
          item('Beitrag 2', 20),
          item('Abmoderation und Hinweis auf Abruf', 5, { extra: { Grafik: 'Abspann' } }),
        ],
      },
    ],
    pages: { regieplan: { title: 'Quellen und Plan B', body: '# Quellen und Plan B\n\nDer Ablauf steht im Regieplan an der Livesendung.\n\n## Quellen\n- Kameras\n- Präsentation\n- Zugeschaltete Gäste\n- Einspieler\n\n## Plan B\n- Leitung fällt aus: Mobilfunk-Bündelung\n- Gast fällt aus: Einspieler oder Moderation\n- Totalausfall: Pausenbild und Hinweis' } },
    firstStep: 'Trage den Sendetermin ein und passe den Regieplan an der Livesendung an.',
    changes: 'Neu: Regieplan als Ablaufplan mit Spalten für Quelle, Grafik und Ton.',
  },

  /* ---------------- Orte ---------------- */
  T14: { site: 'Kursort', changes: 'Neu: Kursort mit Adresse und Anfahrt in der Übersicht.' },
  T15: { site: 'Schule', changes: 'Neu: Ort mit Adresse in der Übersicht.' },
  T46: { site: 'Neuer Standort', changes: 'Neu: neuer Standort mit Adresse und Anfahrt in der Übersicht.' },
  T65: { site: 'Tagungsort', changes: 'Neu: Tagungsort mit Adresse und Anfahrt in der Übersicht.' },
  T74: { site: 'Grundstück', changes: 'Neu: Grundstück mit Adresse in der Übersicht.' },
  T75: { site: 'Grundstück', changes: 'Neu: Grundstück mit Adresse in der Übersicht.' },
  T102: { site: 'Standort', changes: 'Neu: Standort mit Adresse in der Übersicht.' },
  T113: { site: 'Standort', changes: 'Neu: Standort mit Adresse in der Übersicht.' },

  /* ---------------- Protokoll vor Ort ---------------- */
  T70: { tasks: { 'abnahme-t': { description: protocol('Bauabnahme') }, vorbegehung: { description: protocol('Bauabnahme') + ' Für die interne Vorbegehung genügt es ohne Unterschrift.' } }, changes: 'Abnahme und Vorbegehung mit „Protokoll vor Ort“ (Vorlage Bauabnahme).' },
  T71: { tasks: { begehung: { description: protocol('Bauabnahme') } }, changes: 'Gewährleistungsbegehung mit „Protokoll vor Ort“.' },
  T73: { tasks: { abnahme: { description: protocol('Bauabnahme') } }, changes: 'Abnahme beim Kunden mit „Protokoll vor Ort“.' },
  T95: { tasks: { abnahme: { description: protocol('Gartenabnahme') } }, changes: 'Abnahme mit „Protokoll vor Ort“ (Vorlage Gartenabnahme).' },
  T99: {
    tasks: { vorabnahme: { description: protocol('Wohnungsübergabe') }, uebergabe: { description: protocol('Wohnungsübergabe') + ' Zählerstände als Punkte erfassen.' } },
    pages: { protokoll: { title: 'Übergabe – Hinweise', body: '# Übergabe – Hinweise\n\nDas Übergabeprotokoll entsteht mit „Protokoll vor Ort“ (Vorlage Wohnungsübergabe) – Raum für Raum mit Fotos, Zählerständen und Unterschrift beider Seiten, als versiegeltes PDF in der Ablage.\n\n## Vorher klären\n- Schlüsselanzahl\n- Schönheitsreparaturen laut Vertrag\n- Kaution' } },
    changes: 'Vorabnahme und Übergabe mit „Protokoll vor Ort“ (Vorlage Wohnungsübergabe) statt Notizvorlage.',
  },
  T108: { tasks: { 'annahme-t': { description: protocol('Fahrzeugannahme') } }, changes: 'Fahrzeugannahme mit „Protokoll vor Ort“.' },
  T109: { tasks: { 'uebergabe-t': { description: protocol('Fahrzeugannahme') + ' Bei der Übergabe Zustand, Ausstattung und Einweisung festhalten.' } }, changes: 'Übergabe mit „Protokoll vor Ort“.' },
  T119: { tasks: { abnahme: { description: protocol('Inbetriebnahme') } }, changes: 'Abnahme und Übergabe mit „Protokoll vor Ort“ (Vorlage Inbetriebnahme).' },
  T121: { tasks: { ibn: { description: protocol('Inbetriebnahme') } }, changes: 'Inbetriebnahme mit „Protokoll vor Ort“.' },

  /* ---------------- Stundenkontingent ---------------- */
  T82: {
    tasks: { stand: { title: 'Kontingent im Blick behalten', description: 'Das Stundenkontingent steht unter Zeit › Auswerten bei Kunde/Kostenstelle: Stunden je Monat und Warnschwelle eintragen – die Leitung bekommt bei Warnschwelle und 100 % einen Hinweis, der Monatsbericht entsteht als PDF.' } },
    firstStep: 'Lege unter Zeit › Auswerten das Monatskontingent und die Warnschwelle fest.',
    changes: 'Das Kontingent führt jetzt Werft selbst (Zeit › Auswerten): Ampel, Hinweis bei Warnschwelle, Monatsbericht als PDF.',
  },
};
