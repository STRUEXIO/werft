import type { SearchContentHit } from '@werft/contracts';
export function resultHref(hit: SearchContentHit): string {
  const root = `/p/${hit.projectId}`;
  const routes = {
    task: ['', { aufgabe: hit.id }], comment: ['', { aufgabe: hit.containerId ?? hit.id, aufgabenbereich: 'kommentare' }],
    page: ['/notizen', { seite: hit.id }], file: ['/dateien', { datei: hit.id, ...(hit.containerId ? { ordner: hit.containerId } : {}) }],
    folder: ['/dateien', { ordner: hit.id }], topic: ['/gespraeche', { thema: hit.id }], journal: ['/journal', { eintrag: hit.id }],
    event: ['/termine', { termin: hit.id }], contact: ['/personen', { kontakt: hit.id }], intake: ['/eingang', { vorgang: hit.id }],
    decision: ['/freigaben', { entscheidung: hit.id }], goal: ['/ziele', { ziel: hit.id }], risk: ['/ziele', { risiko: hit.id }],
    budget: ['/budget', { position: hit.id }], shift: ['/einsaetze', { einsatz: hit.id }], poll: ['/abstimmungen', { abstimmung: hit.id }], project: ['', {}],
  } as const;
  const [path, params] = routes[hit.kind];
  return root + path + '?' + new URLSearchParams(params as Record<string, string>);
}
