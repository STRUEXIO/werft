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
  /** Report state to the display; once everything is saved, the draft is done */
  const statusKey = `task:${task.id}`;
  // own, already sent versions (the own live echo is not a foreign conflict) and the current text
  const sent = useRef(new Set<string>());
  const current = useRef(value);
  current.current = value;
  // R04: Getting the last Design writing attempt permanently? Otherwise, never agree to "locally secured".
  const durable = useRef(true);
  /** Last error: as long as the saver is locked, it stops (further typing does not make it “stored”) */
  const lastFail = useRef<SerialState | null>(null);
  /** Check 0.167.2: Rejection is a conscious action of its own – back to the confirmed status */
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
  // ADR 0175: Report to the head even after closing (background storage), therefore not via React
  const report = (s: SerialState) => {
    // R03/R04: the draft only disappears when the appropriate (latest) version is confirmed – `saved` comes only without open
    if (s.kind === 'saved') drafts.clear(draftKey);
    lastFail.current = s.kind === 'failed' && s.reason !== 'offline' ? s : null;
    const label = t('task.description');
    const safe = durable.current;
    const keep = safe ? {} : unsafeExtra();
    if (s.kind === 'saving') setOp(statusKey, { id: 'description', label, state: 'saving', ...keep }, task.projectId);
    else if (s.kind === 'saved' || s.kind === 'idle') setOp(statusKey, { id: 'description', label, state: 'saved' }, task.projectId);
    else if (s.reason === 'offline') setOp(statusKey, { id: 'description', label, state: 'waiting', reason: t(safe ? 'save.draftLocal' : 'save.notDurable'), ...keep }, task.projectId);
    else {
      // R02: only get temporary error “try again” about `retry`That really unlocks the lock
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
          // Withdrawal of rights/Deleted/Rejected: the text remains at least copyable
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
              expectedVersion = current.version; // only other fields changed: resave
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

  // Draft from a previous session (reload, crash, offline): restore instead of lose
  useEffect(() => {
    const raw = drafts.get<{ text: string; base: string; format?: number }>(draftKey);
    const d = raw && (raw.format === 1 ? { text: serializeDescription(JSON.parse(raw.text)), base: serializeDescription(JSON.parse(raw.base)) } : { text: serializeDescription(descriptionFromText(raw.text)), base: serializeDescription(descriptionFromText(raw.base)) });
    const server = documentValue(task);
    if (!d || d.text === server) return drafts.clear(draftKey);
    setValue(d.text);
    if (d.base === server) {
      // Since then, no one has changed the description: just keep saving
      saver.current!.change(d.text);
      setRestored(true);
    } else {
      // Changed now: the person decides (same choice as in a live conflict)
      base.current = d.base;
      saver.current!.hold(d.text);
      setFromDraft(true);
      setConflict(task);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // If you're not going to be able to type (not yet sent) and someone else, you're going to be able to change it.
  // Changes the description, never silently overwrite (A08): stop and let the person decide.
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

  // When closed, still store open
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
