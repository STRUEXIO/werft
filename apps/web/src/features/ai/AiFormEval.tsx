import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiFormEvalDto, IntakeFormDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import { noteInJournal } from './aiJournalNote.js';

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/** Text of the evaluation for a note (plain lines, „- “ become a list) */
export function evalNoteText(r: AiFormEvalDto): string {
  const lines = [r.summary, '', t('aiEval.figures', { n: r.total })];
  for (const f of r.fields) {
    if (f.counts?.length) lines.push(`- ${f.label}: ${f.counts.map((c) => `${c.value} (${c.n})`).join(', ')}`);
    else if (f.avg !== undefined && f.avg !== null) lines.push(`- ${f.label}: ${t('aiEval.avg', { avg: String(f.avg), min: String(f.min ?? '–'), max: String(f.max ?? '–') })}`);
  }
  if (r.points.length) lines.push('', t('aiEval.points'), ...r.points.map((p) => `- ${p.text} (${p.n})`));
  if (r.wishes.length) lines.push('', t('aiEval.wishes'), ...r.wishes.map((w) => `- ${w}`));
  return lines.join('\n');
}

/**
 * ADR 0329: evaluation of a form's submissions – figures counted by Werft, free text summarised by the AI.
 * „Als Notiz speichern“ keeps it in the project; with the AI journal on, the facts are noted there as well.
 */
export function AiFormEval({ projectId, form, journal, onClose }: { projectId: string; form: IntakeFormDto; journal: boolean; onClose: () => void }) {
  const [focus, setFocus] = useState('');
  const [busy, setBusy] = useState<'' | 'run' | 'note'>('');
  const [r, setR] = useState<AiFormEvalDto | null>(null);
  const [noted, setNoted] = useState(false);
  async function run() {
    setBusy('run');
    try {
      setR(await api.post<AiFormEvalDto>(`/api/forms/${form.id}/ai/evaluate`, focus.trim() ? { focus: focus.trim() } : {}));
      setNoted(false);
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  }
  async function saveNote() {
    if (!r) return;
    setBusy('note');
    try {
      await api.post(`/api/projects/${projectId}/pages`, { opId: newOpId(), id: newUuid(), title: t('aiEval.noteTitle', { title: form.title }), text: evalNoteText(r) });
      toast(t('aiEval.noteSaved'), { kind: 'success' });
      if (journal && !noted) setNoted(await noteInJournal(projectId, r.resultId));
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('aiEval.title', { title: form.title })} wide>
      <div className="space-y-4" data-ai-eval="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('aiEval.intro')}</p>
        <div className="flex flex-wrap gap-2">
          <Input value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={500} placeholder={t('aiEval.focus')} aria-label={t('aiEval.focus')} className="min-w-0 flex-1 basis-64" />
          <Button variant="primary" busy={busy === 'run'} onClick={() => void run()} data-ai-eval-run="">
            <Sparkles className="size-4" aria-hidden /> {t(r ? 'aiEval.again' : 'aiEval.run')}
          </Button>
        </div>
        {r && (
          <div className="space-y-4" data-ai-eval-result="">
            <section className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-900 dark:bg-violet-950/30">
              <p className="text-xs font-semibold tracking-wide text-violet-700 uppercase dark:text-violet-300">{t('aiEval.total', { n: r.total })}</p>
              <p className="mt-2 leading-relaxed">{r.summary}</p>
            </section>
            <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {r.fields.filter((f) => f.counts?.length || (f.avg !== undefined && f.avg !== null)).map((f) => {
                const max = Math.max(1, ...(f.counts ?? []).map((c) => c.n));
                return (
                  <div key={f.key} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-700" data-ai-eval-field={f.key}>
                    <p className="text-sm font-medium">{f.label} <span className="font-normal text-zinc-500">· {t('aiEval.answered', { n: f.answered })}</span></p>
                    {f.counts ? (
                      <ul className="space-y-1">
                        {f.counts.slice(0, 8).map((c) => (
                          <li key={c.value} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-sm">
                            <span className="truncate" title={c.value}>{c.value}</span>
                            <span className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800"><span className="block h-2 rounded-full bg-violet-500" style={{ width: `${(c.n / max) * 100}%` }} /></span>
                            <span className="text-zinc-600 tabular-nums dark:text-zinc-400">{c.n}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-2xl font-semibold tabular-nums">{String(f.avg).replace('.', ',')} <span className="text-sm font-normal text-zinc-500">{t('aiEval.range', { min: String(f.min ?? '–'), max: String(f.max ?? '–') })}</span></p>
                    )}
                  </div>
                );
              })}
            </section>
            {!!r.points.length && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{t('aiEval.points')}</h3>
                <ul className="space-y-1 text-sm">
                  {r.points.map((p) => (
                    <li key={p.text} className="flex items-baseline gap-2"><span className="min-w-8 rounded-full bg-zinc-100 px-2 text-center text-xs tabular-nums dark:bg-zinc-800">{p.n}</span>{p.text}</li>
                  ))}
                </ul>
              </section>
            )}
            {!!r.wishes.length && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{t('aiEval.wishes')}</h3>
                <ul className="list-disc space-y-1 pl-6 text-sm">{r.wishes.map((w) => <li key={w}>{w}</li>)}</ul>
              </section>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-700">
              <Button variant="primary" busy={busy === 'note'} onClick={() => void saveNote()} data-ai-eval-note="">{t('aiEval.saveNote')}</Button>
              {journal && !noted && <Button variant="secondary" onClick={() => void noteInJournal(projectId, r.resultId).then(setNoted)} data-ai-eval-journal="">{t('aiNote.toJournal')}</Button>}
              {noted && <span className="text-sm text-emerald-700 dark:text-emerald-400">{t('aiNote.written')}</span>}
              <span className="text-xs text-zinc-500">{t('aiNote.via', { host: r.host, model: r.model })}</span>
            </div>
            {journal && !noted && <p className="text-xs text-zinc-500">{t('aiEval.journalHint')}</p>}
          </div>
        )}
      </div>
    </Sheet>
  );
}
