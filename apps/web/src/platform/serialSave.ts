/**
 * Entwürfe mit Versionsnummer speichern (aus KaBa übernommen, Leitlinie Seite 7): höchstens ein Speichervorgang
 * gleichzeitig. Änderungen während eines laufenden Vorgangs werden danach mit der bestätigten Version nachgespeichert.
 * „Gespeichert“ gilt erst, wenn keine neuere Änderung mehr offen ist; eine ältere Antwort überschreibt nie eine
 * neuere Eingabe.
 */
/**
 * Fehlerarten (Nachprüfung 0.167.1, R02): `error` ist vorübergehend (5xx, 408, 429, unbekannt) und lässt sich über
 * `retry()` erneut senden. `invalid` (Eingabe abgelehnt), `forbidden` (Recht entzogen), `gone` (gelöscht) und
 * `conflict` (Version) brauchen eine Entscheidung und werden nie still wiederholt.
 */
export type SaveFailure = 'conflict' | 'gone' | 'forbidden' | 'invalid' | 'offline' | 'error';
/** Vorgabe für `classify` über HTTP-Status/Code */
export function classifyStatus(status: number, code?: string): SaveFailure {
  if (code === 'version_conflict') return 'conflict';
  if (status === 0) return 'offline';
  if (status === 404 || status === 410) return 'gone';
  if (status === 403 || status === 401) return 'forbidden';
  if (status >= 500 || status === 408 || status === 429) return 'error';
  return 'invalid';
}
export type SerialState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'failed'; reason: SaveFailure; message?: string };

export interface SerialSaverOptions<T> {
  /** Speichert `value` auf Basis von `revision`; liefert die neue Revision */
  send: (value: T, revision: number) => Promise<number>;
  classify: (e: unknown) => SaveFailure;
  onState: (s: SerialState) => void;
  delayMs?: number;
}

export class SerialSaver<T> {
  revision = 0;
  private value: T | undefined;
  private seq = 0;
  private savedSeq = 0;
  private running: Promise<void> | null = null;
  private blocked: SaveFailure | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private offlineDelay = 0;

  constructor(private o: SerialSaverOptions<T>) {}

  setOptions(o: SerialSaverOptions<T>) {
    this.o = o;
  }

  /** Stand vom Server übernehmen – nichts offen */
  reset(value: T, revision: number) {
    clearTimeout(this.timer);
    this.value = value;
    this.revision = revision;
    this.savedSeq = this.seq;
    this.blocked = null;
  }

  /** Neuere Revision vom Server bekannt (Live-Ereignis), ohne eigene offene Eingabe zu verwerfen */
  advance(revision: number) {
    if (!this.running && revision > this.revision) this.revision = revision;
  }

  change(value: T) {
    this.value = value;
    this.seq++;
    // A1 (Briefing Arbeitsalltag): eine korrigierte, zuvor abgelehnte Eingabe ist wieder speicherbar
    if (this.blocked === 'invalid') this.blocked = null;
    clearTimeout(this.timer);
    if (!this.blocked) this.timer = setTimeout(() => void this.flush(), this.o.delayMs ?? 800);
  }

  get dirty() {
    return this.seq > this.savedSeq;
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    if (!this.dirty || this.blocked) return Promise.resolve();
    this.running = this.loop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async loop() {
    while (this.dirty && !this.blocked) {
      const seq = this.seq;
      this.o.onState({ kind: 'saving' });
      try {
        this.revision = await this.o.send(this.value as T, this.revision);
        this.savedSeq = Math.max(this.savedSeq, seq);
        this.offlineDelay = 0;
        if (!this.dirty) this.o.onState({ kind: 'saved' });
      } catch (e) {
        const reason = this.o.classify(e);
        if (reason !== 'offline') this.blocked = reason;
        else {
          // Netz weg: selbst erneut versuchen (2 s, 4 s … höchstens 30 s); die Eingabe bleibt solange hier
          this.offlineDelay = Math.min(30_000, this.offlineDelay ? this.offlineDelay * 2 : 2000);
          this.timer = setTimeout(() => void this.flush(), this.offlineDelay);
        }
        this.o.onState({ kind: 'failed', reason, message: (e as Error)?.message });
        return;
      }
    }
  }

  /** Wert übernehmen, aber erst nach einer Entscheidung speichern (z. B. wiederhergestellter Entwurf im Konflikt) */
  hold(value: T, reason: SaveFailure = 'conflict') {
    clearTimeout(this.timer);
    this.value = value;
    this.seq++;
    this.blocked = reason;
  }

  /**
   * „Erneut versuchen“ (R02): nur vorübergehende Fehler entsperren und den NEUESTEN Stand senden. Ein laufender Versuch
   * wird nicht verdoppelt (Doppelklick → derselbe Lauf). Konflikt, Rechte, Löschen und abgelehnte Eingaben bleiben
   * gesperrt – dort entscheidet die Person.
   */
  retry(): Promise<void> {
    if (this.running) return this.running;
    if (this.blocked && this.blocked !== 'error') return Promise.resolve();
    this.blocked = null;
    return this.flush();
  }

  get blockedBy(): SaveFailure | null {
    return this.blocked;
  }

  /** Nach einer Entscheidung (Konflikt) weiterspeichern */
  unblock(revision: number) {
    this.revision = revision;
    this.blocked = null;
    return this.flush();
  }
}
