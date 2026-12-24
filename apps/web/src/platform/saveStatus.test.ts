import { describe, expect, it } from 'vitest';
import { ApiError } from './api.js';
import { Outbox, type OutboxDeps, type OutboxEntry } from './outbox.js';
import { connectOutbox, contentOf, discardOp, dismissOp, hasUnsafe, hideOp, opOf, problemList, setOp, statusOf, track } from './saveStatus.js';
import { drafts, setDraftUser } from './drafts.js';

/** Ausgangskorb mit steuerbarer Antwort (wie outbox.test.ts) */
function makeBox() {
  const store: { entries?: OutboxEntry[] } = {};
  let respond: (e: OutboxEntry) => Promise<unknown> = async () => ({});
  const deps: OutboxDeps = {
    send: (e) => respond(e),
    load: () => (store.entries ? structuredClone(store.entries) : []),
    save: (l) => ((store.entries = structuredClone(l)), true),
    loadTabs: () => ({}),
    saveTabs: () => {},
    now: () => Date.now(),
    tab: 'A',
    setTimer: () => 0,
    clearTimer: () => {},
  };
  const b = new Outbox(deps);
  b.register('task.update', { done: () => {}, fail: () => {} });
  b.register('task.assignees', { done: () => {}, fail: () => {} });
  b.setUser('u1');
  return { b, respondWith: (fn: typeof respond) => (respond = fn) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const upd = (opId: string, patch: object, taskId = 't1') => ({ opId, kind: 'task.update', projectId: 'p', method: 'PATCH' as const, url: `/api/tasks/${taskId}`, body: { opId, expectedVersion: 1, patch }, overlay: { type: 'patch' as const, taskId, fields: patch } });

describe('objektbezogener Speicherstatus (ADR 0175)', () => {
  it('ordnet Einträge dem Inhalt zu; Kommentare/Abnahmen sind ausdrückliche Handlungen', () => {
    expect(contentOf({ kind: 'task.update', url: '/api/tasks/0e4f0b3e-0000-4000-8000-000000000001', overlay: undefined, meta: undefined })).toBe('task:0e4f0b3e-0000-4000-8000-000000000001');
    expect(contentOf({ kind: 'checklist.update', url: '/api/checklist/x', overlay: { type: 'checkPatch', taskId: 't9', itemId: 'i', fields: {} }, meta: undefined })).toBe('task:t9');
    expect(contentOf({ kind: 'comment.create', url: '/api/tasks/t/comments', overlay: undefined, meta: undefined })).toBeNull();
    expect(contentOf({ kind: 'approval.decide', url: '/api/approvals/a/decide', overlay: undefined, meta: undefined })).toBeNull();
    expect(opOf({ kind: 'task.update', body: { patch: { title: 'x' } }, overlay: undefined })).toEqual({ id: 'task.update:title', label: 'Titel' });
    // Verknüpfungen zählen beim Inhalt, an dem sie gesetzt werden
    expect(contentOf({ kind: 'link.set', url: '/api/projects/p/links', overlay: undefined, meta: undefined, body: { from: { kind: 'event', id: 'e1' }, to: { kind: 'task', id: 't1' }, on: true } })).toBe('event:e1');
  });

  it('„Gespeichert“ erst ohne offene Vorgänge; eine ältere Antwort beendet „Wird gespeichert“ nicht vorzeitig (A05)', async () => {
    const { b, respondWith } = makeBox();
    connectOutbox(b);
    let release!: () => void;
    respondWith(() => new Promise((r) => (release = () => r({}))));
    expect(statusOf('task:t1').state).toBe('idle');
    void b.enqueue(upd('o1', { title: 'A' }));
    void b.enqueue(upd('o2', { description: 'B' }));
    await flush();
    expect(statusOf('task:t1').state).toBe('saving');
    respondWith(async () => ({}));
    release();
    await flush();
    await flush();
    expect(statusOf('task:t1').state).toBe('saved');
    expect(statusOf('task:t2').state).toBe('idle'); // andere Aufgabe unberührt
  });

  it('Teilfehler bleibt sichtbar, ein späterer Erfolg eines anderen Felds verdeckt ihn nicht (A06)', async () => {
    const { b, respondWith } = makeBox();
    connectOutbox(b);
    respondWith(async (e) => {
      if ((e.body as { patch: Record<string, unknown> }).patch.priority) throw new ApiError(422, { code: 'unprocessable', message: 'Ungültig' });
      return {};
    });
    void b.enqueue(upd('p1', { priority: 9 }, 't3')).catch(() => {});
    void b.enqueue(upd('p2', { accent: 'red' }, 't3'));
    await flush();
    await flush();
    const s = statusOf('task:t3');
    expect(s.state).toBe('failed');
    expect(s.problems.map((x) => x.label)).toEqual(['Priorität']);
    expect(problemList().some((x) => x.key === 'task:t3' && x.projectId === 'p')).toBe(true);
    // derselbe Vorgang gelingt → behoben
    respondWith(async () => ({}));
    void b.enqueue(upd('p3', { priority: 2 }, 't3'));
    await flush();
    await flush();
    expect(statusOf('task:t3').state).toBe('saved');
  });

  it('Konflikt vor Fehler vor Offline vor Speichern; Ausblenden ist bewusst', async () => {
    setOp('task:t4', { id: 'cover', label: 'Titelbild', state: 'saving' });
    expect(statusOf('task:t4').state).toBe('saving');
    setOp('task:t4', { id: 'description', label: 'Beschreibung', state: 'waiting' });
    expect(['pending', 'offline']).toContain(statusOf('task:t4').state);
    setOp('task:t4', { id: 'cover', label: 'Titelbild', state: 'failed', reason: 'zu groß' });
    expect(statusOf('task:t4').state).toBe('failed');
    setOp('task:t4', { id: 'description', label: 'Beschreibung', state: 'conflict' });
    expect(statusOf('task:t4').state).toBe('conflict');
    dismissOp('task:t4', 'description');
    dismissOp('task:t4', 'cover');
    expect(statusOf('task:t4').state).toBe('idle');
    await track('task:t4', 'design', 'Farbe', Promise.resolve(1));
    await flush();
    expect(statusOf('task:t4').state).toBe('saved');
  });

  describe('Nachprüfung 0.167.1 R03: Antworten gehören zu ihrem Versuch', () => {
    const later = () => {
      let ok!: (v: unknown) => void;
      let ko!: (e: unknown) => void;
      const p = new Promise((a, b) => ((ok = a), (ko = b)));
      p.catch(() => {});
      return { p, ok, ko };
    };
    const err = new ApiError(500, { code: 'internal', message: 'Serverfehler' });

    it('A läuft, B scheitert, A gelingt verspätet: B bleibt als Fehler sichtbar', async () => {
      const a = later();
      const b = later();
      track('event:r1', 'event.patch', 'Termin', a.p).catch(() => {});
      track('event:r1', 'event.patch', 'Termin', b.p).catch(() => {});
      b.ko(err);
      await flush();
      expect(statusOf('event:r1').state).toBe('failed');
      a.ok(1);
      await flush();
      expect(statusOf('event:r1').state).toBe('failed');
    });

    it('A läuft, B läuft, A gelingt: B bleibt offen, noch kein „Gespeichert“', async () => {
      const a = later();
      const b = later();
      track('event:r2', 'event.patch', 'Termin', a.p);
      track('event:r2', 'event.patch', 'Termin', b.p);
      a.ok(1);
      await flush();
      expect(statusOf('event:r2').state).toBe('saving');
      b.ok(2);
      await flush();
      expect(statusOf('event:r2').state).toBe('saved');
    });

    it('umgekehrte Reihenfolge: B gelingt, A scheitert verspätet → bleibt „Gespeichert“ (neuerer Stand bestätigt)', async () => {
      const a = later();
      const b = later();
      track('event:r3', 'event.patch', 'Termin', a.p).catch(() => {});
      track('event:r3', 'event.patch', 'Termin', b.p);
      b.ok(2);
      await flush();
      a.ko(err);
      await flush();
      expect(statusOf('event:r3').state).toBe('saved');
      expect(problemList().some((x) => x.key === 'event:r3')).toBe(false);
    });

    it('verschiedene Felder/Inhalte gehen nicht ineinander über', async () => {
      const a = later();
      const b = later();
      track('goal:r4', 'goals.shared', 'Freigabe', a.p).catch(() => {});
      track('goal:r4', 'goals.state', 'Stand', b.p);
      track('goal:r5', 'goals.shared', 'Freigabe', Promise.resolve(1));
      a.ko(err);
      b.ok(1);
      await flush();
      expect(statusOf('goal:r4').state).toBe('failed');
      expect(statusOf('goal:r4').problems.map((x) => x.label)).toEqual(['Freigabe']);
      expect(statusOf('goal:r5').state).toBe('saved');
    });

    it('Ausgangskorb: eine verspätete Antwort auf einen älteren Eintrag löscht keinen neueren Fehler', () => {
      setOp('task:r6', { id: 'task.update:title', label: 'Titel', state: 'failed', reason: 'neu abgelehnt', gen: 200 });
      setOp('task:r6', { id: 'task.update:title', label: 'Titel', state: 'saved', gen: 100 });
      expect(statusOf('task:r6').state).toBe('failed');
      setOp('task:r6', { id: 'task.update:title', label: 'Titel', state: 'saved', gen: 300 });
      expect(statusOf('task:r6').state).toBe('saved');
    });
  });

  describe('Nachprüfung 0.167.1 R01/R04: offen und nicht dauerhaft gesichert', () => {
    it('getippter Titel ist „Änderung offen“ statt „Gespeichert“; Rückkehr zum alten Wert löst auf', async () => {
      await track('task:r7', 'cover', 'Titelbild', Promise.resolve(1));
      await flush();
      expect(statusOf('task:r7').state).toBe('saved');
      setOp('task:r7', { id: 'title.draft', label: 'Titel', state: 'dirty' });
      expect(statusOf('task:r7').state).toBe('dirty');
      dismissOp('task:r7', 'title.draft');
      expect(statusOf('task:r7').state).toBe('saved');
    });

    it('nicht dauerhaft gesicherte Eingabe: nie „lokal gesichert“, Kopieren angeboten, Warnung beim Verlassen', () => {
      expect(hasUnsafe()).toBe(false);
      setOp('task:r8', { id: 'description', label: 'Beschreibung', state: 'waiting', durable: false, copy: () => 'Text' });
      const s = statusOf('task:r8');
      expect(s.state).toBe('local-only');
      expect(s.unsafe[0]!.copy!()).toBe('Text');
      expect(hasUnsafe()).toBe(true);
      setOp('task:r8', { id: 'description', label: 'Beschreibung', state: 'saved' });
      expect(hasUnsafe()).toBe(false);
    });

    it('drafts.set meldet jeden fehlgeschlagenen Schreibversuch (Speicher nach dem Start voll)', () => {
      // Browser-Speicher nachbilden: erst nimmt er an, dann ist er voll, dann wieder frei
      let full = false;
      const mem = new Map<string, string>();
      const g = globalThis as { localStorage?: unknown };
      const prev = g.localStorage;
      g.localStorage = {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (full) throw new Error('QuotaExceededError');
          mem.set(k, v);
        },
        removeItem: (k: string) => void mem.delete(k),
        key: () => null,
        length: 0,
      };
      try {
        setDraftUser('u1');
        expect(drafts.set('desc.x', { text: 'a' })).toBe(true);
        full = true;
        expect(drafts.set('desc.x', { text: 'ab' })).toBe(false);
        full = false;
        expect(drafts.set('desc.x', { text: 'abc' })).toBe(true);
      } finally {
        g.localStorage = prev;
        setDraftUser(null);
      }
    });
  });

  describe('Nachprüfung 0.167.2: ungesicherte Entwürfe bleiben geschützt und erreichbar', () => {
    it('„Ausblenden“ blendet nur die Meldung aus – Schutz und Warnung bleiben; Verwerfen ist getrennt', () => {
      let discarded = 0;
      setOp('task:u1', { id: 'description', label: 'Beschreibung', state: 'failed', reason: 'Serverfehler', durable: false, copy: () => 'Nur hier', discard: () => discarded++ });
      expect(statusOf('task:u1').state).toBe('failed');
      hideOp('task:u1', 'description');
      const s = statusOf('task:u1');
      expect(s.problems).toEqual([]);
      expect(s.state).toBe('local-only');
      expect(s.unsafe[0]!.copy!()).toBe('Nur hier');
      expect(hasUnsafe()).toBe(true);
      expect(problemList().some((x) => x.key === 'task:u1')).toBe(true);
      expect(discarded).toBe(0);
      discardOp('task:u1', 'description');
      expect(discarded).toBe(1);
      expect(hasUnsafe()).toBe(false);
      expect(statusOf('task:u1').state).toBe('idle');
    });

    it('„Ausblenden“ eines dauerhaft gesicherten Fehlers entfernt ihn wie bisher', () => {
      setOp('task:u2', { id: 'cover', label: 'Titelbild', state: 'failed', reason: 'zu groß' });
      hideOp('task:u2', 'cover');
      expect(statusOf('task:u2').state).toBe('idle');
      expect(problemList().some((x) => x.key === 'task:u2')).toBe(false);
    });

    it('globaler Hinweis: wartender, ungesicherter Offline-Entwurf ist enthalten – mit Kopiermöglichkeit', () => {
      setOp('task:u3', { id: 'description', label: 'Beschreibung', state: 'waiting', durable: false, copy: () => 'Offline getippt' }, 'p9');
      const hit = problemList().find((x) => x.key === 'task:u3');
      expect(hit?.projectId).toBe('p9');
      expect(hit?.ops[0]!.copy!()).toBe('Offline getippt');
      // dauerhaft gesichert wartend gehört NICHT in den Hinweis (kein Problem)
      setOp('task:u4', { id: 'description', label: 'Beschreibung', state: 'waiting' }, 'p9');
      expect(problemList().some((x) => x.key === 'task:u4')).toBe(false);
      dismissOp('task:u3', 'description');
      dismissOp('task:u4', 'description');
    });
  });
});
