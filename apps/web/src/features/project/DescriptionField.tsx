import { useEffect, useRef, useState } from 'react';
import type { ProjectMemberDto, TaskDto } from '@werft/contracts';
import { descriptionFromText, descriptionText, serializeDescription } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { setOp } from '../../platform/saveStatus.js';
import { upsertTask } from '../../platform/realtime.js';
import { classifyStatus, SerialSaver, type SerialState } from '../../platform/serialSave.js';
import { Button, Notice } from '../../ui/ui.js';
import { sendWithRetry } from './taskActions.js';
import { DescriptionEditor } from './DescriptionEditor.js';
const documentValue = (task: TaskDto) => serializeDescription(task.descriptionDoc ?? descriptionFromText(task.description ?? ''));

export default function DescriptionField({ task, members }: { task: TaskDto; members: ProjectMemberDto[] }) {
  const [value, setValue] = useState(documentValue(task));

  const [conflict, setConflict] = useState<TaskDto | null>(null);
  const base = useRef(documentValue(task));
  const saver = useRef<SerialSaver<string> | null>(null);
  const [restored, setRestored] = useState(false);
  const [fromDraft, setFromDraft] = useState(false);
  const draftKey = `desc.${task.id}`;
  /** Zustand an die Anzeige melden; sobald alles gespeichert ist, ist der Entwurf erledigt */
  const statusKey = `task:${task.id}`;
  // eigene, schon gesendete Fassungen (das eigene Live-Echo ist kein fremder Konflikt) und der aktuelle Text
  const sent = useRef(new Set<string>());
  const current = useRef(value);
  current.current = value;
  // R04: Gelang der LETZTE Entwurfs-Schreibversuch dauerhaft? Sonst nie „lokal gesichert“ zusagen.
  const durable = useRef(true);
  /** letzter Fehler: solange der Saver gesperrt ist, bleibt er stehen (weiteres Tippen macht daraus kein „Wird gespeichert“) */
  const lastFail = useRef<SerialState | null>(null);
  /** Nachprüfung 0.167.2: Verwerfen ist eine eigene, bewusste Aktion – zurück auf den bestätigten Stand */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const discard = () => {
    const s = saver.current;
    if (s) s.reset(base.current, s.revision);
    drafts.clear(draftKey);
    if (mounted.current) setValue(base.current);
  };
  const unsafeExtra = () => ({ durable: false as const, copy: () => descriptionText(JSON.parse(current.current)), discard });
  // ADR 0175: Stand an den Kopf melden – auch nach dem Schließen (Hintergrundspeicherung), deshalb nicht über React
  const report = (s: SerialState) => {
    // R03/R04: der Entwurf verschwindet erst, wenn die passende (neueste) Fassung bestätigt ist – `saved` kommt nur ohne Offenes
    if (s.kind === 'saved') drafts.clear(draftKey);
    lastFail.current = s.kind === 'failed' && s.reason !== 'offline' ? s : null;
    const label = t('task.description');
    const safe = durable.current;
    const keep = safe ? {} : unsafeExtra();
    if (s.kind === 'saving') setOp(statusKey, { id: 'description', label, state: 'saving', ...keep }, task.projectId);
    else if (s.kind === 'saved' || s.kind === 'idle') setOp(statusKey, { id: 'description', label, state: 'saved' }, task.projectId);
    else if (s.reason === 'offline') setOp(statusKey, { id: 'description', label, state: 'waiting', reason: t(safe ? 'save.draftLocal' : 'save.notDurable'), ...keep }, task.projectId);
    else {
      // R02: nur vorübergehende Fehler bekommen „Erneut versuchen“ (über `retry`, das die Sperre wirklich löst)
      const reason =
        s.reason === 'conflict' ? t('task.descConflict') : s.reason === 'forbidden' ? t('save.forbidden') : s.reason === 'gone' ? t('save.gone') : s.reason === 'invalid' ? [s.message, t('save.invalid')].filter(Boolean).join(' ') : s.message;
      setOp(
        statusKey,
        {
          id: 'description',
          label,
          state: s.reason === 'error' || s.reason === 'invalid' ? 'failed' : 'conflict',
          reason: safe ? reason : [reason, t('save.notDurable')].filter(Boolean).join(' '),
          retry: s.reason === 'error' ? () => void saver.current?.retry() : undefined,
          // Rechteentzug/Gelöscht/abgelehnt: der Text bleibt wenigstens kopierbar
          ...(safe && s.reason !== 'forbidden' && s.reason !== 'gone' ? {} : { copy: () => descriptionText(JSON.parse(current.current)) }),
          ...(safe ? {} : unsafeExtra()),
        },
        task.projectId,
      );
    }
  };

  if (!saver.current) {
    saver.current = new SerialSaver<string>({
      send: async (text, revision) => {
        let expectedVersion = revision;
        for (;;) {
          const body = { opId: newOpId(), expectedVersion, patch: { descriptionDoc: JSON.parse(text) } };
          sent.current.add(text);
          try {
            const saved = await sendWithRetry(() => api.patch<TaskDto>(`/api/tasks/${task.id}`, body));
            base.current = documentValue(saved);
            upsertTask(task.projectId, saved);
            return saved.version;
          } catch (err) {
            const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as TaskDto) : null;
            if (current && (documentValue(current)) === base.current) {
              expectedVersion = current.version; // nur andere Felder geändert: weiterspeichern
              continue;
            }
            if (current) setConflict(current);
            throw err;
          }
        }
      },
      classify: (e) => (e instanceof ApiError ? classifyStatus(e.status, e.code) : 'error'),
      onState: report,
      delayMs: 700,
    });
    saver.current.reset(documentValue(task), task.version);
  }

  // Entwurf aus einer früheren Sitzung (Neuladen, Absturz, Offline): wiederherstellen statt verlieren
  useEffect(() => {
    const raw = drafts.get<{ text: string; base: string; format?: number }>(draftKey);
    const d = raw && (raw.format === 1 ? { text: serializeDescription(JSON.parse(raw.text)), base: serializeDescription(JSON.parse(raw.base)) } : { text: serializeDescription(descriptionFromText(raw.text)), base: serializeDescription(descriptionFromText(raw.base)) });
    const server = documentValue(task);
    if (!d || d.text === server) return drafts.clear(draftKey);
    setValue(d.text);
    if (d.base === server) {
      // Seitdem hat niemand die Beschreibung geändert: einfach weiterspeichern
      saver.current!.change(d.text);
      setRestored(true);
    } else {
      // Inzwischen geändert: die Person entscheidet (gleiche Auswahl wie bei einem Live-Konflikt)
      base.current = d.base;
      saver.current!.hold(d.text);
      setFromDraft(true);
      setConflict(task);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Fremde Änderungen übernehmen, wenn hier nichts offen ist. Tippt man gerade (noch nicht gesendet) und jemand anderes
  // ändert die Beschreibung, nie still überschreiben (A08): anhalten und die Person entscheiden lassen.
  useEffect(() => {
    const s = saver.current!;
    const server = documentValue(task);
    if (!s.dirty && !conflict) {
      setValue(server);
      base.current = server;
      s.reset(server, task.version);
    } else if (s.dirty && !conflict && server !== base.current && !sent.current.has(server)) {
      s.hold(current.current);
      setConflict(task);
      report({ kind: 'failed', reason: 'conflict' });
    } else s.advance(task.version);
  }, [task.description, task.descriptionDoc, task.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Beim Schließen Offenes noch speichern
  useEffect(() => () => void saver.current?.flush(), []);

  return (
    <div className="space-y-2">
      <DescriptionEditor aiWrite task={task} members={members} value={value} onChange={(next) => {
        setValue(next);
        durable.current = drafts.set(draftKey, { text: next, base: base.current, format: 1 });
        saver.current!.change(next);
        if (saver.current!.blockedBy && lastFail.current) report(lastFail.current);
        else if (!conflict) setOp(statusKey, { id: 'description', label: t('task.description'), state: 'saving', ...(durable.current ? {} : unsafeExtra()) }, task.projectId);
      }} onBlur={() => void saver.current!.flush()} />
      {restored && !conflict && <p className="text-xs text-zinc-500">{t('task.draftRestored')}</p>}
      {conflict && (
        <Notice kind="error">
          <span className="block">{fromDraft ? t('task.draftConflict') : t('task.descConflict')}</span>
          <span className="mt-2 flex flex-wrap gap-2">
            <Button
              onClick={() => {
                base.current = documentValue(conflict);
                setConflict(null);
                setFromDraft(false);
                void saver.current!.unblock(conflict.version);
              }}
            >
              {fromDraft ? t('task.keepDraft') : t('task.keepMine')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setValue(documentValue(conflict));
                base.current = documentValue(conflict);
                saver.current!.reset(documentValue(conflict), conflict.version);
                drafts.clear(draftKey);
                upsertTask(task.projectId, conflict);
                setConflict(null);
                setFromDraft(false);
                setOp(statusKey, { id: 'description', label: t('task.description'), state: 'saved' }, task.projectId);
              }}
            >
              {fromDraft ? t('task.dropDraft') : t('task.takeTheirs')}
            </Button>
          </span>
        </Notice>
      )}
    </div>
  );
}
