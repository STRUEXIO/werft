/**
 * Save drafts with version number (taken from KaBa, guideline page 7): maximum one storage operation at a time.
 * Changes made during a running operation are then restored with the confirmed version. Saved is valid only if
 * no newer change is left open; an older response never overwrites a newer input.
 */
/**
 * Types of errors (check 0.167.1, R02): `error` is temporary (5xx, 408, 429, unknown) and can be resent via
 * `retry()`. `invalid` (input rejected), `forbidden` (right withdrawn), `gone` (deleted) and `conflict`
 * (version) need a decision and are never silently repeated.
 */
export type SaveFailure = 'conflict' | 'gone' | 'forbidden' | 'invalid' | 'offline' | 'error';
/** Specification for `classify` over HTTP-Status/Code */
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
  /** Saves `value` based on `revision`; delivers the new revision */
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

  /** Take over the status of the server – nothing open */
  reset(value: T, revision: number) {
    clearTimeout(this.timer);
    this.value = value;
    this.revision = revision;
    this.savedSeq = this.seq;
    this.blocked = null;
  }

  /** Newer revision from the server known (live event) without discarding own open input */
  advance(revision: number) {
    if (!this.running && revision > this.revision) this.revision = revision;
  }

  change(value: T) {
    this.value = value;
    this.seq++;
    // A1 (briefing everyday work): a corrected, previously rejected input can be stored again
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
          // Net away: try again (2 s, 4 s... maximum 30 s); the input remains here
          this.offlineDelay = Math.min(30_000, this.offlineDelay ? this.offlineDelay * 2 : 2000);
          this.timer = setTimeout(() => void this.flush(), this.offlineDelay);
        }
        this.o.onState({ kind: 'failed', reason, message: (e as Error)?.message });
        return;
      }
    }
  }

  /** Accept value, but only save after a decision (e.g. restored design in conflict) */
  hold(value: T, reason: SaveFailure = 'conflict') {
    clearTimeout(this.timer);
    this.value = value;
    this.seq++;
    this.blocked = reason;
  }

  /**
   * “Re-try” (R02): only temporary errors unlock and the latest Send a stand. An ongoing attempt is not doubled
   * (double click → same run). Conflict, rights, deletion and rejected entries remain blocked - there the person
   * decides.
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

  /** After a decision (conflict) */
  unblock(revision: number) {
    this.revision = revision;
    this.blocked = null;
    return this.flush();
  }
}
