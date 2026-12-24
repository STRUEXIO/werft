import '../../i18n/deLazy.js';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { useAiStatus } from '../ai/useAi.js';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Copy, Download, GripVertical, Trash2 } from 'lucide-react';
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useDragSensors } from '../project/TaskList.js';
import { FormPreview } from './FormPreview.js';
import { FORM_FIELD_KINDS, FORM_PREFILL_KINDS, taskTargetFits, type AreaDto, type CustomFieldDto, type FormField, type FormFieldKind, type IntakeChannelDto, type IntakeFormDto, type IntakeRetentionDto } from '@werft/contracts';
import { conditionProblem } from '@werft/domain';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { FORM_PATTERNS, type FormPattern } from './formPatterns.js';

/**
 * Formulare des Projekteingangs (G03, ADR 0064) – verwaltet von der Projektleitung. Neu ist immer ein Entwurf; erst
 * „Öffnen“ macht die Adresse nutzbar, „Pausieren“ nimmt nichts mehr an (Daten bleiben). Ausblenden des Eingangs
 * pausiert kein Formular – das ist ein eigener Schritt.
 */
const key = (pid: string) => ['p', pid, 'intake', 'forms'];

const AiFormDraft = lazy(() => import('../ai/AiFormDraft.js').then((m) => ({ default: m.AiFormDraft })));
const AiFormEval = lazy(() => import('../ai/AiFormEval.js').then((m) => ({ default: m.AiFormEval })));

const STARTER: FormField[] = [
  { key: 'anliegen', label: 'Worum geht es?', kind: 'text', required: true, role: 'subject' },
  { key: 'nachricht', label: 'Beschreibung', kind: 'long', required: false },
  { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
  { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: true, role: 'email' },
];

export function FormsSheet({ projectId, areas, onClose }: { projectId: string; areas: AreaDto[]; onClose: () => void }) {
  const q = useQuery({ queryKey: key(projectId), queryFn: () => api.get<{ items: IntakeFormDto[] }>(`/api/projects/${projectId}/forms`) });
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const ai = useAiStatus(projectId, true);
  const [drafting, setDrafting] = useState(false);
  const [evaluating, setEvaluating] = useState<IntakeFormDto | null>(null);
  const reload = () => void queryClient.invalidateQueries({ queryKey: key(projectId) });
  const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
  async function create(pattern?: Pick<FormPattern, 'title' | 'intro' | 'confirm' | 'fields' | 'verifyEmail'>) {
    const id = newUuid();
    try {
      const body = pattern ? { title: pattern.title, intro: pattern.intro, confirm: pattern.confirm, fields: pattern.fields, verifyEmail: pattern.verifyEmail } : { title: t('forms.newTitle'), intro: '', confirm: t('forms.defaultConfirm'), fields: STARTER };
      await api.post(`/api/projects/${projectId}/forms`, { opId: newOpId(), id, ...body });
      reload();
      setEditing(id);
    } catch (e) {
      fail(e);
    }
  }
  async function setState(f: IntakeFormDto, state: IntakeFormDto['state']) {
    try {
      await api.patch(`/api/forms/${f.id}`, { opId: newOpId(), expectedVersion: f.version, patch: { state } });
      toast(t(`forms.stateDone.${state}` as MessageKey));
    } catch (e) {
      fail(e);
    }
    reload();
  }
  // ADR 0252: Formular löschen – eingegangene Vorgänge bleiben im Eingang
  async function remove(f: IntakeFormDto) {
    try {
      await api.del(`/api/forms/${f.id}`, { opId: newOpId(), expectedVersion: f.version });
      toast(t('forms.deleted'), { kind: 'success' });
      setRemoving(null);
      if (editing === f.id) setEditing(null);
    } catch (e) {
      fail(e);
    }
    reload();
  }
  const url = (f: IntakeFormDto) => `${location.origin}/f/${f.token}`;
  return (
    <Sheet open onClose={onClose} title={t('forms.sources')} wide="workspace" tinted>
      <div className="space-y-4" data-forms-sheet="">
        <MailChannel projectId={projectId} />
        <Retention projectId={projectId} />
        <div className="sheet-surface space-y-3"><h3 className="text-sm font-semibold">{t('forms.heading')}</h3>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('forms.intro')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => void create()} data-form-new="">
            {t('forms.new')}
          </Button>
          {/* ADR 0099: Muster mit nur den nötigen Fragen – ebenfalls als Entwurf */}
          <span className="text-xs text-zinc-500">{t('forms.patterns')}</span>
          {FORM_PATTERNS.map((p) => (
            <Button key={p.key} variant="secondary" onClick={() => void create(p)} data-form-pattern={p.key}>
              {t(`forms.pattern.${p.key}` as MessageKey)}
            </Button>
          ))}
          {ai.data?.enabled && (
            <Button variant="secondary" onClick={() => setDrafting(!drafting)} aria-expanded={drafting} data-ai-form-open="">
              <Sparkles className="size-4" aria-hidden />
              {t('aiForm.open')}
            </Button>
          )}
        </div>
        {drafting && ai.data && (
          <Suspense fallback={null}>
            <AiFormDraft projectId={projectId} status={ai.data} onCreate={(d) => create(d)} onClose={() => setDrafting(false)} />
          </Suspense>
        )}
        </div>
        {(q.data?.items ?? []).map((f) => (
          <section key={f.id} className="sheet-surface space-y-3" data-form={f.id}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{f.title}</span>
                <span className="block text-xs text-zinc-500" data-form-state={f.state}>
                  {t(`forms.state.${f.state}` as MessageKey)} · {t('forms.submissions', { n: f.submissions })}
                  {f.verifyEmail && ` · ${t('forms.verifyShort')}`}
                  {f.challenge && ` · ${t('forms.challengeShort')}`}
                </span>
              </span>
              {f.state !== 'open' ? (
                <Button variant="secondary" onClick={() => void setState(f, 'open')}>
                  {t('forms.open')}
                </Button>
              ) : (
                <Button variant="ghost" onClick={() => void setState(f, 'paused')}>
                  {t('forms.pause')}
                </Button>
              )}
              <Button variant="ghost" onClick={() => setEditing(editing === f.id ? null : f.id)} aria-expanded={editing === f.id}>
                {t('forms.edit')}
              </Button>
              <Button variant="ghost" onClick={() => setRemoving(removing === f.id ? null : f.id)} aria-expanded={removing === f.id} aria-label={t('forms.delete', { title: f.title })} title={t('forms.delete', { title: f.title })} data-form-delete={f.id}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
            {removing === f.id && (
              <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/40" data-form-delete-confirm="">
                <p>{t(f.state === 'open' ? 'forms.deleteHintOpen' : 'forms.deleteHint', { n: f.submissions })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="danger" onClick={() => void remove(f)} data-form-delete-ok="">
                    {t('forms.deleteOk')}
                  </Button>
                  <Button variant="ghost" onClick={() => setRemoving(null)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}
            {f.state === 'open' && (
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-form-url="">
                  {url(f)}
                </code>
                <Button variant="ghost" onClick={() => void copyText(url(f)).then((ok) => toast(ok ? t('forms.copied') : url(f)))} aria-label={t('forms.copy')}>
                  <Copy className="size-4" aria-hidden />
                </Button>
              </div>
            )}
            {f.state === 'open' && f.embedOrigins.length > 0 && <EmbedSnippet form={f} url={url(f)} />}
            {f.submissions > 0 && (
              <div className="flex flex-wrap gap-x-4">
                <a href={`/api/forms/${f.id}/export.xlsx`} download className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--color-accent-text)] underline-offset-2 hover:underline" data-form-export-xlsx="">
                  <Download className="size-4" aria-hidden />
                  {t('forms.exportXlsx', { n: f.submissions })}
                </a>
                <a href={`/api/forms/${f.id}/export.csv`} download className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--color-accent-text)] underline-offset-2 hover:underline" data-form-export="">
                  <Download className="size-4" aria-hidden />
                  {t('forms.export', { n: f.submissions })}
                </a>
                {ai.data?.enabled && (
                  <button type="button" onClick={() => setEvaluating(f)} className="inline-flex min-h-11 items-center gap-2 text-sm text-violet-700 underline-offset-2 hover:underline dark:text-violet-300" data-form-ai-eval="">
                    <Sparkles className="size-4" aria-hidden />
                    {t('aiEval.open')}
                  </button>
                )}
              </div>
            )}
            {f.state === 'draft' && <p className="text-xs text-zinc-500">{t('forms.draftHint')}</p>}
            {editing === f.id && <Editor form={f} areas={areas} onSaved={reload} />}
          </section>
        ))}
        {q.data && !q.data.items.length && <Notice>{t('forms.none')}</Notice>}
      </div>
      {evaluating && <Suspense fallback={null}><AiFormEval projectId={projectId} form={evaluating} journal={!!ai.data?.journal} onClose={() => setEvaluating(null)} /></Suspense>}
    </Sheet>
  );
}

/** ADR 0065: Mail-Eingang des Projekts – Plus-Adresse öffnen/pausieren (Mails an eine pausierte Adresse bleiben liegen) */
/** ADR 0090: abgeschlossene Vorgänge nach Frist kürzen, Spam löschen */
function Retention({ projectId }: { projectId: string }) {
  const q = useQuery({ queryKey: ['p', projectId, 'intake', 'retention'], queryFn: () => api.get<IntakeRetentionDto>(`/api/projects/${projectId}/intake/retention`) });
  if (!q.data) return null;
  async function set(v: string) {
    try {
      await api.put(`/api/projects/${projectId}/intake/retention`, { opId: newOpId(), days: v ? Number(v) : null });
      void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'intake', 'retention'] });
      toast(t('intake.retentionSaved'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
  }
  const options = [null, 90, 180, 365, 730];
  return (
    <section className="sheet-surface space-y-3" data-intake-retention="">
      <h3 className="text-sm font-semibold">{t('intake.retention')}</h3>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('intake.retentionHint')}</p>
      <Select value={q.data.days === null ? '' : String(q.data.days)} onChange={(e) => void set(e.target.value)} disabled={!q.data.canEdit} aria-label={t('intake.retention')} className="w-auto">
        {[...new Set([...options, q.data.days])].map((d) => (
          <option key={d ?? 'nie'} value={d === null ? '' : String(d)}>
            {d === null ? t('intake.retentionNever') : t('intake.retentionDays', { n: d })}
          </option>
        ))}
      </Select>
    </section>
  );
}

function MailChannel({ projectId }: { projectId: string }) {
  const q = useQuery({ queryKey: ['p', projectId, 'intake', 'channel'], queryFn: () => api.get<IntakeChannelDto>(`/api/projects/${projectId}/intake/channel`) });
  const c = q.data;
  async function set(state: 'open' | 'paused') {
    try {
      await api.put(`/api/projects/${projectId}/intake/channel`, { opId: newOpId(), state });
      toast(t(state === 'open' ? 'mailin.opened' : 'mailin.paused'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
    void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'intake', 'channel'] });
  }
  if (!c) return null;
  return (
    <section className="sheet-surface space-y-3" data-mail-channel={c.state ?? 'none'}>
      <h3 className="text-sm font-semibold">{t('mailin.title')}</h3>
      {!c.configured ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('mailin.notConfigured')}</p>
      ) : !c.address ? (
        <>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('mailin.intro')}</p>
          <Button variant="secondary" onClick={() => void set('open')}>
            {t('mailin.create')}
          </Button>
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-mail-address="">
              {c.address}
            </code>
            <Button variant="ghost" onClick={() => void copyText(c.address!).then((ok) => { if (ok) toast(t('forms.copied')); })} aria-label={t('mailin.copy')}>
              <Copy className="size-4" aria-hidden />
            </Button>
          </div>
          <p className="text-xs text-zinc-500">{t(c.state === 'open' ? 'mailin.openHint' : 'mailin.pausedHint')}</p>
          <Button variant={c.state === 'open' ? 'ghost' : 'secondary'} onClick={() => void set(c.state === 'open' ? 'paused' : 'open')}>
            {t(c.state === 'open' ? 'forms.pause' : 'forms.open')}
          </Button>
        </>
      )}
    </section>
  );
}

function slug(label: string, taken: string[]) {
  const base =
    label
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^(\d)/, 'f_$1')
      .slice(0, 30) || 'feld';
  let k = /^[a-z]/.test(base) ? base : `f_${base}`;
  let i = 2;
  while (taken.includes(k)) k = `${base}_${i++}`;
  return k;
}

/** ADR 0092: Bedingungen, die nach Verschieben/Entfernen/Optionsänderung nicht mehr passen, fallen weg (statt Speicherfehler) */
function sanitize(fs: FormField[]): FormField[] {
  const out: FormField[] = [];
  for (const f of fs) {
    if (f.showIf && conditionProblem([...out, f])) {
      const { showIf: _drop, ...rest } = f;
      out.push(rest);
    } else out.push(f);
  }
  return out;
}

const SEP = '\u0000';

/** „Nur zeigen, wenn …“ – Auswahl aus früheren Auswahl-/Ankreuzfeldern, je ein Wert */
function ConditionSelect({ field, before, onChange }: { field: FormField; before: FormField[]; onChange: (c: FormField['showIf']) => void }) {
  const sources = before.filter((x) => x.kind === 'choice' || x.kind === 'multi' || x.kind === 'check');
  if (!sources.length) return null;
  const value = field.showIf ? `${field.showIf.key}${SEP}${field.showIf.values[0]}` : '';
  return (
    <label className="flex basis-full flex-wrap items-center gap-2 text-xs">
      <span>{t('forms.showIf')}</span>
      <Select
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return onChange(undefined);
          const [key, val] = v.split(SEP);
          onChange({ key: key!, values: [val!] });
        }}
        aria-label={t('forms.showIfLabel', { label: field.label })}
        data-show-if=""
        className="min-w-0 flex-1"
      >
        <option value="">{t('forms.always')}</option>
        {sources.flatMap((src) =>
          (src.kind === 'check' ? (['true', 'false'] as const) : (src.options ?? [])).map((o) => (
            <option key={`${src.key}:${o}`} value={`${src.key}${SEP}${o}`}>
              {src.kind === 'check' ? t(o === 'true' ? 'forms.ifChecked' : 'forms.ifUnchecked', { label: src.label }) : t(src.kind === 'multi' ? 'forms.ifIncludes' : 'forms.ifEquals', { label: src.label, value: o })}
            </option>
          )),
        )}
      </Select>
    </label>
  );
}

function Editor({ form, areas, onSaved }: { form: IntakeFormDto; areas: AreaDto[]; onSaved: () => void }) {
  const [title, setTitle] = useState(form.title);
  const [intro, setIntro] = useState(form.intro);
  const [confirm, setConfirm] = useState(form.confirm);
  const [areaId, setAreaId] = useState(form.areaId ?? '');
  const [verifyEmail, setVerifyEmail] = useState(form.verifyEmail);
  const [challenge, setChallenge] = useState(form.challenge);
  const [limit, setLimit] = useState(form.limit === null ? '' : String(form.limit));
  const [limitText, setLimitText] = useState(form.limitText);
  const [waitlist, setWaitlist] = useState(form.waitlist);
  const [embed, setEmbed] = useState(form.embedOrigins.join('\n'));
  const [fields, setFields] = useState<FormField[]>(form.fields);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<FormFieldKind>('text');
  const [busy, setBusy] = useState(false);
  const set = (i: number, p: Partial<FormField>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...p } : f)));
  const setCondition = (i: number, c: FormField['showIf']) =>
    setFields((fs) =>
      fs.map((f, j) => {
        if (j !== i) return f;
        const { showIf: _old, ...rest } = f;
        return c ? { ...rest, showIf: c } : rest;
      }),
    );
  const move = (i: number, d: -1 | 1) => setFields((fs) => {
    const n = [...fs];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x!);
    return sanitize(n);
  });
  const sensors = useDragSensors();
  // ADR 0305: custom fields of the project as targets for answers
  const custom = useQuery({ queryKey: ['p', form.projectId, 'intake', 'form-targets'], queryFn: () => api.get<{ items: CustomFieldDto[] }>(`/api/projects/${form.projectId}/fields`) });
  function dragEnd(e: DragEndEvent) {
    const from = fields.findIndex((x) => x.key === e.active.id);
    const to = e.over ? fields.findIndex((x) => x.key === e.over!.id) : -1;
    if (from < 0 || to < 0 || from === to) return;
    setFields((fs) => {
      const n = [...fs];
      const [x] = n.splice(from, 1);
      n.splice(to, 0, x!);
      return sanitize(n);
    });
  }
  async function save() {
    setBusy(true);
    try {
      await api.patch(`/api/forms/${form.id}`, { opId: newOpId(), expectedVersion: form.version, patch: { title: title.trim(), intro: intro.trim(), confirm: confirm.trim(), fields, areaId: areaId || null, verifyEmail, challenge, limit: limit.trim() ? Math.max(1, Math.round(Number(limit))) : null, limitText: limitText.trim(), waitlist: limit.trim() !== '' && waitlist, embedOrigins: originsOf(embed) } });
      toast(t('forms.saved'));
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid grid-cols-1 gap-4 border-t border-zinc-100 pt-3 xl:grid-cols-2 dark:border-zinc-800" data-form-editor="">
    <div className="min-w-0 space-y-3">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label={t('forms.titleLabel')} />
      <textarea value={intro} onChange={(e) => setIntro(e.target.value)} rows={2} placeholder={t('forms.introLabel')} aria-label={t('forms.introLabel')} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      <p id={`form-drag-help-${form.id}`} className="sr-only">{t('forms.dragHelp')}</p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dragEnd}>
      <SortableContext items={fields.map((f) => f.key)} strategy={verticalListSortingStrategy}>
      <ul className="space-y-2">
        {fields.map((f, i) => (
          <SortableField key={f.key} id={f.key} section={f.kind === 'section'} label={f.label} helpId={`form-drag-help-${form.id}`}>
            <Input value={f.label} onChange={(e) => set(i, { label: e.target.value })} maxLength={200} aria-label={t('forms.fieldLabel')} className="min-w-40 flex-1" />
            <span className="text-xs text-zinc-500">{t(`forms.kind.${f.kind}` as MessageKey)}</span>
            {f.role && <span className="text-xs text-zinc-500">({t(`forms.role.${f.role}` as MessageKey)})</span>}
            {f.kind !== 'section' && f.kind !== 'consent' && (
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={f.required} onChange={(e) => set(i, { required: e.target.checked })} /> {t('forms.required')}
              </label>
            )}
            {/* ADR 0303: help text under every field; for sections it is the section text */}
            <Input value={f.help ?? ''} onChange={(e) => set(i, { help: e.target.value || undefined })} maxLength={500} aria-label={t(f.kind === 'section' ? 'forms.sectionText' : 'forms.helpLabel', { label: f.label })} placeholder={t(f.kind === 'section' ? 'forms.sectionTextShort' : 'forms.help')} className="basis-full" data-form-help="" />
            {f.kind === 'section' && (
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={!!f.page} onChange={(e) => set(i, { page: e.target.checked || undefined })} data-form-page="" /> {t('forms.page')}
              </label>
            )}
            <TaskTarget field={f} used={fields.filter((x) => x.key !== f.key && x.task).map((x) => x.task!)} custom={custom.data?.items ?? []} onChange={(task) => setFields((fs) => fs.map((x, j) => (j === i ? (task ? { ...x, task } : (({ task: _t, ...rest }) => rest)(x)) : x)))} />
            {FORM_PREFILL_KINDS.includes(f.kind) && (
              <label className="flex items-center gap-1 text-xs" title={t('forms.prefillHint', { key: f.key })}>
                <input type="checkbox" checked={!!f.prefill} onChange={(e) => set(i, { prefill: e.target.checked || undefined })} data-form-prefill="" /> {t('forms.prefill', { key: f.key })}
              </label>
            )}
            {(f.kind === 'choice' || f.kind === 'multi') && (
              <Input value={(f.options ?? []).join(', ')} onChange={(e) => set(i, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} aria-label={t('forms.options')} placeholder={t('forms.options')} className="basis-full" />
            )}
            {f.kind === 'number' && (
              <span className="flex basis-full flex-wrap items-center gap-2 text-xs" data-number-range="">
                <label className="flex items-center gap-1">
                  {t('forms.min')}
                  <Input type="number" value={f.min ?? ''} onChange={(e) => set(i, { min: e.target.value === '' ? undefined : Number(e.target.value) })} className="w-24" aria-label={t('forms.minLabel', { label: f.label })} />
                </label>
                <label className="flex items-center gap-1">
                  {t('forms.max')}
                  <Input type="number" value={f.max ?? ''} onChange={(e) => set(i, { max: e.target.value === '' ? undefined : Number(e.target.value) })} className="w-24" aria-label={t('forms.maxLabel', { label: f.label })} />
                </label>
              </span>
            )}
            <ConditionSelect field={f} before={fields.slice(0, i)} onChange={(c) => setCondition(i, c)} />
            <span className="flex">
              <Button variant="ghost" className="px-2" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('task.up')}>
                <ArrowUp className="size-4" aria-hidden />
              </Button>
              <Button variant="ghost" className="px-2" disabled={i === fields.length - 1} onClick={() => move(i, 1)} aria-label={t('task.down')}>
                <ArrowDown className="size-4" aria-hidden />
              </Button>
              <Button variant="ghost" className="px-2" disabled={f.kind !== 'section' && fields.filter((x) => x.kind !== 'section').length === 1} onClick={() => setFields((fs) => sanitize(fs.filter((_, j) => j !== i)))} aria-label={t('forms.removeField', { label: f.label })}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </span>
          </SortableField>
        ))}
      </ul>
      </SortableContext>
      </DndContext>
      <div className="flex flex-wrap gap-2">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={200} placeholder={t('forms.newField')} aria-label={t('forms.newField')} className="min-w-0 flex-1" />
        <Select value={kind} onChange={(e) => setKind(e.target.value as FormFieldKind)} aria-label={t('forms.kind')}>
          {FORM_FIELD_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`forms.kind.${k}` as MessageKey)}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          disabled={!label.trim()}
          onClick={() => {
            setFields((fs) => [...fs, { key: slug(label, fs.map((x) => x.key)), label: label.trim(), kind, required: kind === 'consent', ...(kind === 'choice' || kind === 'multi' ? { options: [t('forms.optionYes'), t('forms.optionNo')] } : {}) }]);
            setLabel('');
          }}
        >
          {t('forms.addField')}
        </Button>
      </div>
      <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} maxLength={1000} aria-label={t('forms.confirmLabel')} placeholder={t('forms.confirmLabel')} />
      {areas.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t('forms.area')}</span>
          <Select value={areaId} onChange={(e) => setAreaId(e.target.value)} aria-label={t('forms.area')}>
            <option value="">{t('areas.general')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {/* ADR 0099: Bestätigung der Absenderadresse – braucht ein immer sichtbares Pflichtfeld „E-Mail“ */}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={verifyEmail} onChange={(e) => setVerifyEmail(e.target.checked)} data-form-verify="" />
        <span>
          {t('forms.verify')}
          <span className="block text-xs text-zinc-500">{t('forms.verifyHint')}</span>
        </span>
      </label>
      {/* ADR 0317: proof of work in the browser – no third party, no cookies, nothing to click */}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={challenge} onChange={(e) => setChallenge(e.target.checked)} data-form-challenge="" />
        <span>
          {t('forms.challenge')}
          <span className="block text-xs text-zinc-500">{t('forms.challengeHint')}</span>
        </span>
      </label>
      {/* ADR 0303: quota – the form closes itself after N submissions */}
      <div className="space-y-1 text-sm" data-form-limit="">
        <label className="flex flex-wrap items-center gap-2">
          <span>{t('forms.limit')}</span>
          <Input type="number" min={1} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder={t('forms.limitNone')} className="w-28" aria-label={t('forms.limit')} />
          {form.limit !== null && <span className="text-xs text-zinc-500">{t('forms.limitUsed', { n: form.submissions, of: form.limit })}</span>}
        </label>
        {limit.trim() !== '' && (
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-4" checked={waitlist} onChange={(e) => setWaitlist(e.target.checked)} data-form-waitlist="" />
            {t('forms.waitlist')}
          </label>
        )}
        {limit.trim() !== '' && !waitlist && <Input value={limitText} onChange={(e) => setLimitText(e.target.value)} maxLength={1000} placeholder={t('forms.limitText')} aria-label={t('forms.limitText')} />}
      </div>
      {/* ADR 0304: embedding on other sites – only listed https addresses (CSP frame-ancestors) */}
      <label className="block space-y-1 text-sm">
        <span>{t('forms.embed')}</span>
        <textarea value={embed} onChange={(e) => setEmbed(e.target.value)} rows={2} placeholder="https://www.beispiel.de" aria-describedby={`form-embed-hint-${form.id}`} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" data-form-embed="" />
        <span id={`form-embed-hint-${form.id}`} className="block text-xs text-zinc-500">{t('forms.embedHint')}</span>
      </label>
      <Button variant="primary" busy={busy} onClick={() => void save()}>
        {t('forms.save')}
      </Button>
    </div>
    <div className="min-w-0 xl:sticky xl:top-0 xl:self-start">
      <FormPreview title={title} intro={intro} fields={fields} limit={limit.trim() ? Math.max(1, Math.round(Number(limit))) : null} />
    </div>
    </div>
  );
}

/** ADR 0305: which custom field kinds a form field kind can fill */
const CUSTOM_FITS: Record<string, readonly FormFieldKind[]> = { text: ['text', 'long', 'email', 'phone', 'choice'], number: ['number'], date: ['date'], select: ['choice'], checkbox: ['check'] };

/** „Carry into task as …“ – due date, priority, labels or a fitting custom field; each target at most once */
function TaskTarget({ field: f, used, custom, onChange }: { field: FormField; used: string[]; custom: CustomFieldDto[]; onChange: (task: string | null) => void }) {
  const builtIn = (['due', 'priority', 'labels'] as const).filter((x) => taskTargetFits(f.kind, x));
  const fitting = custom.filter((c) => CUSTOM_FITS[c.kind]?.includes(f.kind));
  if (!builtIn.length && !fitting.length && !f.task) return null;
  return (
    <label className="flex basis-full flex-wrap items-center gap-2 text-xs">
      <span>{t('forms.taskTarget')}</span>
      <Select value={f.task ?? ''} onChange={(e) => onChange(e.target.value || null)} aria-label={t('forms.taskTargetLabel', { label: f.label })} className="min-w-0 flex-1" data-form-task="">
        <option value="">{t('forms.taskTargetNone')}</option>
        {builtIn.map((x) => (
          <option key={x} value={x} disabled={used.includes(x)}>
            {t(`forms.taskTarget.${x}` as MessageKey)}
          </option>
        ))}
        {fitting.map((c) => (
          <option key={c.id} value={`field:${c.id}`} disabled={used.includes(`field:${c.id}`)}>
            {t('forms.taskTargetField', { name: c.name })}
          </option>
        ))}
        {f.task?.startsWith('field:') && !fitting.some((c) => `field:${c.id}` === f.task) && <option value={f.task}>{t('forms.taskTargetGone')}</option>}
      </Select>
    </label>
  );
}

/** Addresses from the text field: one per line (commas and spaces also separate); the server checks each */
export function originsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((x) => x.trim().toLowerCase().replace(/\/+$/, '')).filter(Boolean))];
}

/** One field row that can be dragged by its handle; the arrow buttons stay the way without dragging */
function SortableField({ id, section, label, helpId, children }: { id: string; section: boolean; label: string; helpId: string; children: ReactNode }) {
  const sort = useSortable({ id });
  return (
    <li ref={sort.setNodeRef} style={{ transform: CSS.Translate.toString(sort.transform), transition: sort.transition, opacity: sort.isDragging ? 0.4 : undefined }} className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 ${section ? 'border-zinc-300 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900' : 'border-zinc-100 dark:border-zinc-800'}`} data-form-field={id}>
      <button type="button" ref={sort.setActivatorNodeRef} {...sort.attributes} {...sort.listeners} aria-label={t('forms.drag', { label })} aria-describedby={helpId} className="flex size-11 shrink-0 cursor-grab touch-manipulation items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 active:cursor-grabbing dark:hover:bg-zinc-800">
        <GripVertical className="size-4" aria-hidden />
      </button>
      {children}
    </li>
  );
}

/** Copyable iframe code for an open, embeddable form */
function EmbedSnippet({ form, url }: { form: IntakeFormDto; url: string }) {
  const code = `<iframe src="${url}?embed=1" title="${form.title.replace(/"/g, '&quot;')}" style="width:100%;min-height:900px;border:0" loading="lazy"></iframe>`;
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm" data-form-embed-code="">
      <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800">{code}</code>
      <Button variant="ghost" onClick={() => void copyText(code).then((ok) => toast(ok ? t('forms.embedCopied') : code))} aria-label={t('forms.embedCopy')}>
        <Copy className="size-4" aria-hidden />
      </Button>
    </div>
  );
}
