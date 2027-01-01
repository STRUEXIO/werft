import { useImportMatches } from './useImportMatches.js';
import { useWorkCalendar } from '../project/workCalendar.js';
import { FileDrop } from '../../ui/FileDrop.js';
import { useEffect, useId, useMemo, useState } from 'react';
import { Columns3, FileSpreadsheet, FileText } from 'lucide-react';
import { CSV_FIELD_LABELS, matchImportTargets, parseTaskText, TASK_IMPORT_MAX, type ParsedTaskImport } from '@werft/domain';
import type { ProjectSnapshotDto } from '@werft/contracts';
import '../../i18n/deLazy.js';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import { importTasks } from '../project/taskActions.js';
import { isPlanner, readImportFile, type SheetChoice } from './readFile.js';
import { closeTaskImport, type TaskImportTarget } from './store.js';
import { KabaImport } from './KabaImport.js';
import { areaMatcher } from '../areas/areaActions.js';
import { areaChain, pathText } from '../areas/areaPath.js';

const ERRORS: Record<string, MessageKey> = { tooLarge: 'imp.fileTooLarge', oldExcel: 'imp.fileOldExcel', empty: 'imp.fileEmpty', unreadable: 'imp.fileUnreadable' };
const SYNTAX: [string, MessageKey][] = [
  ['- Titel', 'imp.syn.line'],
  ['#Label', 'imp.syn.label'],
  ['@3.11.', 'imp.syn.due'],
  ['  [ ] Punkt', 'imp.syn.check'],
  ['  Notiz', 'imp.syn.note'],
  ['## Status', 'imp.syn.status'],
  ['[x] Titel', 'imp.syn.done'],
];
const fieldCls = 'w-full rounded-lg border border-zinc-300 bg-white p-3 font-mono text-sm leading-relaxed dark:border-zinc-700 dark:bg-zinc-900';

/**
 * 0.63 (ADR 0057): several tasks in this Project – Insert text or select Excel/Planner/CSV, determine
 * destination (list, status), check preview for each status, create`matchImportTargets`.
 */
export function TaskImportDialog({ target, snapshot, guest }: { target: TaskImportTarget; snapshot: ProjectSnapshotDto; guest: boolean }) {
  const id = useId();
  const matchArea = areaMatcher(snapshot.areas, target.areaFilter ?? 'alle');
  const lists = snapshot.lists.filter((l) => !l.id.startsWith('tmp-') && matchArea(l.areaId));
  const [tab, setTab] = useState<'text' | 'file' | 'kaba'>(target.kabaFile && !guest ? 'kaba' : 'text');
  const [text, setText] = useState(target.text ?? '');
  const [listId, setListId] = useState(target.listId ?? lists[0]?.id ?? '');
  const list = lists.find(l => l.id === listId);
  const statuses = useMemo(() => snapshot.statuses.filter(s => (s.listId ?? null) === (list?.ownWorkflow ? listId : null)), [snapshot.statuses, list?.ownWorkflow, listId]);
  const [statusId, setStatusId] = useState(target.statusId ?? statuses.find((s) => s.category !== 'done')?.id ?? '');
  useEffect(() => { if (!statuses.some(s => s.id === statusId)) setStatusId((statuses.find(s => s.category !== 'done') ?? statuses[0])?.id ?? ''); }, [statuses, statusId]);
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<SheetChoice[] | null>(null);
  const [sheet, setSheet] = useState(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const [useSource, setUseSource] = useState<boolean | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});

  const { today, isHoliday } = useWorkCalendar(snapshot.project.id);
  const textParsed = useMemo(() => (text.trim() ? parseTaskText(text, new Date(), { today, isHoliday }) : null), [text, today, isHoliday]);
  const [separate, setSeparate] = useState(false);
  const choice = tab === 'text' ? undefined : sheets?.[sheet];
  const parsed: ParsedTaskImport | null = tab === 'text' ? textParsed : ((separate ? choice?.separate : null) ?? choice?.parsed ?? null);
  const source = tab === 'text' ? 'text' : (parsed?.source ?? (parsed && isPlanner(parsed) ? 'planner' : file && /\.xlsx$/i.test(file.name) ? 'xlsx' : 'csv'));
  const useSourceColumns = !!parsed?.hasColumns && (useSource ?? true);
  const targets = useMemo(
    () => (parsed ? matchImportTargets(parsed.plan, { statuses, labels: snapshot.labels }, { statusId: statusId || null, useSourceColumns: useSourceColumns && !guest }) : null),
    [parsed, statuses, snapshot.labels, statusId, useSourceColumns, guest],
  );
  const members = snapshot.members.filter((m) => m.role !== 'guest');
  useEffect(() => {
    // People from the file: suggest the same names or email addresses among project members
    const auto: Record<string, string> = {};
    for (const m of parsed?.plan.members ?? []) {
      const k = m.name.trim().toLowerCase();
      const hit = members.find((p) => p.name.trim().toLowerCase() === k || p.email.toLowerCase() === k);
      if (hit) auto[m.key] = hit.userId;
    }
    setMap(auto);
  }, [parsed?.plan.members]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = parsed?.plan.tasks.length ?? 0;
  const tooMany = n > TASK_IMPORT_MAX;
  const wip = (targets?.counts ?? [])
    .filter((c) => !c.isNew)
    .map((c) => {
      const s = statuses.find((x) => x.id === c.target);
      return s?.wipLimit ? { s, add: c.tasks } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  const review = useImportMatches(snapshot.project.id, parsed, guest);
  const submit = () => {
    if (!parsed || !n || tooMany || !list || review.failed || review.pending) return;
    const memberMap: Record<string, string | null> = {};
    for (const m of parsed.plan.members) memberMap[m.key] = map[m.key] || null;
    const statusFor = (key: string) => {
      const x = targets?.statusFor[key];
      return x && 'id' in x ? x.id : undefined;
    };
    void importTasks(
      { projectId: snapshot.project.id, listId, statusId: statusId || undefined, sectionId: listId === target.listId ? target.sectionId : undefined, useSourceColumns, source, memberMap, plan: { ...parsed.plan, tasks: review.tasks } },
      { listId, text: tab === 'text' ? text : undefined, undo: !guest && !review.rows.some(row => row.action === 'update'), statusFor },
    ).catch(() => {});
    closeTaskImport();
  };

  return (
    <Sheet open onClose={closeTaskImport} title={t('imp.title')} wide>
      <div className="space-y-4">
        <div role="tablist" aria-label={t('imp.title')} className="flex flex-wrap gap-1">
          {(
            [
              ['text', 'imp.tabText', <FileText key="t" className="size-4" aria-hidden />],
              ['file', 'imp.tabFile', <FileSpreadsheet key="f" className="size-4" aria-hidden />],
              // ADR 0273: whole KaBa boards – not for guests (creates statuses and labels)
              ...(guest ? [] : ([['kaba', 'imp.tabKaba', <Columns3 key="k" className="size-4" aria-hidden />]] as const)),
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium ${tab === id ? 'bg-accent text-on-accent' : 'bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700'}`}
            >
              {icon}
              {t(label)}
            </button>
          ))}
        </div>

        {tab === 'kaba' ? (
          <KabaImport snapshot={snapshot} lists={lists} initialListId={list ? listId : ''} initialFile={target.kabaFile} />
        ) : (
        <>
        {tab === 'text' ? (
          <div className="space-y-2">
            <label className="flex flex-col gap-2 text-sm font-medium">
              <span>{t('imp.textLabel')}</span>
              <textarea autoFocus rows={7} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('imp.textPlaceholder')} className={fieldCls} />
            </label>
            <details className="rounded-xl bg-zinc-100 p-3 text-xs dark:bg-zinc-800">
              <summary className="cursor-pointer text-sm font-medium">{t('imp.howTo')}</summary>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {SYNTAX.map(([code, key]) => (
                  <div key={code} className="contents">
                    <dt>
                      <code className="rounded bg-white px-1 whitespace-pre dark:bg-zinc-900">{code}</code>
                    </dt>
                    <dd className="text-zinc-600 dark:text-zinc-400">{t(key)}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2 text-zinc-600 dark:text-zinc-400">{t('imp.syn.table')}</p>
            </details>
          </div>
        ) : (
          <div className="space-y-3">
            <FileDrop label={t('imp.filePick')} hint={t('imp.fileHint')} accept=".xlsx,.csv,.tsv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onFiles={files => void pick(files[0] ?? null)} />
            {file && <p className="break-all text-sm font-medium">{file.name}</p>}
            {choice?.separate && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={separate} onChange={e => setSeparate(e.target.checked)} />
              {t('imp.separate')}
            </label>}
            {fileError && <Notice kind="error">{fileError}</Notice>}
            {sheets && sheets.length > 1 && (
              <div className="flex flex-col gap-2 text-sm font-medium">
                <label htmlFor={`${id}-sheet`}>{t('imp.sheet')}</label>
                <Select id={`${id}-sheet`} value={sheet} onChange={(e) => setSheet(Number(e.target.value))}>
                  {sheets.map((s, i) => (
                    <option key={s.name} value={i}>
                      {s.name} ({s.parsed.plan.tasks.length})
                    </option>
                  ))}
                </Select>
              </div>
            )}
            {parsed?.mapping?.length ? (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-zinc-500">{t('imp.recognized')}</span>
                {parsed.mapping.map((m) => (
                  <span key={m.field} className="rounded-full bg-zinc-100 px-3 py-0.5 text-xs dark:bg-zinc-800">
                    {CSV_FIELD_LABELS[m.field]} ← „{m.header}“
                  </span>
                ))}
              </p>
            ) : null}
          </div>
        )}

        <p className="break-words text-sm" data-task-import-destination="">{list ? t('imp.destination', { list: list.name ?? t('imp.list'), area: list.areaId ? pathText(areaChain(snapshot.areas, list.areaId)) : t('areas.general') }) : t(lists.length ? 'imp.chooseDestination' : 'imp.noTargetLists')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(lists.length > 1 || lists.length > 0 && !list) && (
            <div className="flex flex-col gap-2 text-sm font-medium">
              <label htmlFor={`${id}-list`}>{t('imp.list')}</label>
              <Select id={`${id}-list`} value={list ? listId : ''} onChange={(e) => setListId(e.target.value)}>
                {!list && <option value="" disabled>{t('imp.list')}</option>}
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name ?? t('imp.list')} · {l.areaId ? pathText(areaChain(snapshot.areas, l.areaId)) : t('areas.general')}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-2 text-sm font-medium">
            <label htmlFor={`${id}-status`}>{useSourceColumns ? t('imp.statusFallback') : t('imp.status')}</label>
            <Select id={`${id}-status`} value={statusId} onChange={(e) => setStatusId(e.target.value)}>
              {statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {parsed?.hasColumns && !guest && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={useSourceColumns} onChange={(e) => setUseSource(e.target.checked)} />
            <span>
              {t('imp.useColumns')}
              <span className="block text-xs text-zinc-500">{t('imp.useColumnsHint')}</span>
            </span>
          </label>
        )}

        {parsed && targets && (
          <section aria-label={t('imp.preview')} aria-live="polite" className="space-y-2">
            <h3 className="text-sm font-semibold">{t('imp.preview')}</h3>
            {n ? (
              <ul className="space-y-1 text-sm" data-testid="import-targets">
                {targets.counts.map((c) => (
                  <li key={c.target} className="flex flex-wrap items-center gap-2">
                    <span>{c.tasks === 1 ? t('imp.toStatus1', { name: c.name }) : t('imp.toStatus', { n: c.tasks, name: c.name })}</span>
                    {c.isNew && <span className="rounded-full bg-zinc-100 px-2 py-px text-xs dark:bg-zinc-800">{t('imp.newStatus')}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-500">{t('imp.nothing')}</p>
            )}
            {targets.newLabels.length > 0 && !guest && <p className="text-sm">{t('imp.newLabels', { names: targets.newLabels.map((l) => l.name).join(', ') })}</p>}
            {guest && (targets.newLabels.length > 0 || targets.newStatuses.length > 0) && <p className="text-sm text-zinc-500">{t('imp.guestNote')}</p>}
            {n > 0 && (
              <ol className="max-h-40 list-inside list-decimal overflow-y-auto text-sm text-zinc-600 dark:text-zinc-400">
                {parsed.plan.tasks.slice(0, 50).map((x) => (
                  <li key={x.key} className="break-words">
                    {x.title} {x.dueDate && <time className="whitespace-nowrap font-medium" dateTime={x.dueDate}>{formatDue(x.dueDate)}</time>}
                  </li>
                ))}
                {n > 50 && <li className="list-none">{t('imp.more', { n: n - 50 })}</li>}
              </ol>
            )}
            {review.pending && <p>{t('imp.checking')}</p>}
            {review.failed && <Notice kind="error">{t('imp.checkFailed')}</Notice>}
            {!!review.rows.length && <fieldset className="space-y-2 text-sm">
              <legend className="font-semibold">{t('imp.matches', { n: review.rows.length })}</legend>
              <p>{t('imp.changes')}</p>
              {review.rows.map(({ task, old, action }) => <label key={task.key} className="block break-words">
                <strong>{old.externalId}</strong> · {old.title} ({old.dueDate ?? '–'}) → {task.title} ({task.dueDate ?? old.dueDate ?? '–'})
                <Select value={action} onChange={e => review.choose(task.key, e.target.value as typeof action)}>
                  <option value="skip">{t('imp.skipMatch')}</option>
                  {snapshot.project.role === 'lead' && <option value="update">{t('imp.updateMatch')}</option>}
                  <option value="copy">{t('imp.copyMatch')}</option>
                </Select>
              </label>)}
            </fieldset>}
            {!!parsed.rows?.length && <details className="text-sm">
              <summary className="cursor-pointer font-medium">{t('imp.reviewRows', { n: parsed.rows.length })}</summary>
              <ul className="max-h-60 space-y-2 overflow-auto break-words py-2">
                {parsed.rows.map(row => <li key={row.line}>
                  <strong>{t('imp.rowNumber', { n: row.line })} · {row.title}</strong>
                  {row.parent && <p>{t(row.checklist ? 'imp.asCheck' : 'imp.asChild', { title: row.parent })}</p>}
                  {!!row.lost.length && <p>{t('imp.omitted', { fields: row.lost.join(', ') })}</p>}
                </li>)}
              </ul>
            </details>}
            {parsed.warnings.map((w) => (
              <Notice key={w}>{w}</Notice>
            ))}
            {wip.map(({ s, add }) => (
              <Notice key={s.id}>{t('imp.wip', { name: s.name, n: add, limit: s.wipLimit! })}</Notice>
            ))}
            {tooMany && <Notice kind="error">{t('imp.tooMany', { n: TASK_IMPORT_MAX })}</Notice>}
          </section>
        )}

        {parsed && parsed.plan.members.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('imp.people')}</legend>
            <p className="text-xs text-zinc-500">{t('imp.peopleHint')}</p>
            {parsed.plan.members.map((m) => (
              <label key={m.key} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-32 flex-1 truncate">{m.name}</span>
                <Select aria-label={m.name} className="min-w-48 flex-1" value={map[m.key] ?? ''} onChange={(e) => setMap((x) => ({ ...x, [m.key]: e.target.value }))}>
                  <option value="">{t('imp.notAssigned')}</option>
                  {members.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
            ))}
          </fieldset>
        )}

        <p className="text-xs text-zinc-500">{t('imp.syncNote')}</p>
        <div className="flex justify-end gap-2 pb-[env(safe-area-inset-bottom)]">
          <Button type="button" variant="ghost" onClick={closeTaskImport}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" disabled={!n || tooMany || !list || !!review.pending || review.failed} onClick={submit}>
            {review.rows.length ? t('imp.applyMatches') : n > 1 ? t('imp.submit', { n }) : n === 1 ? t('imp.submit1') : t('imp.submit0')}
          </Button>
        </div>
        </>
        )}
      </div>
    </Sheet>
  );

  async function pick(f: File | null) {
    setSeparate(false);
    setFile(f);
    setSheets(null);
    setSheet(0);
    setFileError(null);
    setUseSource(null);
    if (!f) return;
    const r = await readImportFile(f);
    if ('error' in r) setFileError(r.detail ?? t(ERRORS[r.error]!));
    else {
      setSheets(r.sheets);
      setSheet(r.best);
    }
  }
}
