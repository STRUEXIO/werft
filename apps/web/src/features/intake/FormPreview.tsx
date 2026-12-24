import { useState } from 'react';
import type { FormAnswer, FormField } from '@werft/contracts';
import { shownFieldKeys } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { FieldInput, SectionHead } from './PublicForm.js';
import { pagesOf } from './formPages.js';

/**
 * Live preview of a form while it is edited (ADR 0304): the same field components as the public page, conditions and
 * pages work, nothing is sent. Desktop or phone width. Files show as a placeholder (no upload from the preview).
 */
export function FormPreview({ title, intro, fields, limit }: { title: string; intro: string; fields: FormField[]; limit: number | null }) {
  const [phone, setPhone] = useState(false);
  const [answers, setAnswers] = useState<Record<string, FormAnswer>>({});
  const [page, setPage] = useState(0);
  const pages = pagesOf(fields);
  const at = Math.min(page, pages.length - 1);
  const shown = shownFieldKeys(fields, answers);
  return (
    <div className="space-y-2" data-form-preview="">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="flex-1 text-sm font-semibold">{t('forms.preview')}</h4>
        <div role="group" aria-label={t('forms.previewWidth')} className="flex rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-700">
          {([false, true] as const).map((p) => (
            <button key={String(p)} type="button" aria-pressed={phone === p} onClick={() => setPhone(p)} className={`min-h-9 rounded-md px-3 text-xs ${phone === p ? 'bg-zinc-200 font-medium dark:bg-zinc-700' : ''}`}>
              {t(p ? 'forms.previewPhone' : 'forms.previewDesktop')}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl bg-zinc-100 p-3 dark:bg-zinc-950">
        <div className={`mx-auto space-y-6 rounded-lg bg-white p-4 shadow-sm dark:bg-zinc-900 ${phone ? 'w-[360px] max-w-full' : 'w-full'}`} data-preview-width={phone ? 'phone' : 'desktop'}>
          <header className="space-y-2">
            <p className="text-xl font-semibold">{title || t('forms.newTitle')}</p>
            {intro && at === 0 && <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{intro}</p>}
            {limit !== null && <p className="text-sm font-medium">{t('pform.left', { n: limit })}</p>}
            {pages.length > 1 && <p className="text-xs text-zinc-500">{t('pform.step', { n: at + 1, of: pages.length })}</p>}
          </header>
          {(pages[at] ?? []).map((f) =>
            !shown.has(f.key) ? null : f.kind === 'section' ? (
              <SectionHead key={f.key} field={f} />
            ) : f.kind === 'file' ? (
              <div key={f.key} className="space-y-1">
                <span className="block text-sm font-medium">{f.label}</span>
                <div className="rounded-lg border-2 border-dashed border-zinc-300 p-4 text-center text-xs text-zinc-500 dark:border-zinc-700">{t('forms.previewFile')}</div>
              </div>
            ) : (
              <FieldInput key={f.key} field={{ ...f, key: `preview-${f.key}` }} value={answers[f.key]} onChange={(v) => setAnswers((a) => ({ ...a, [f.key]: v }))} />
            ),
          )}
          <div className="flex flex-wrap gap-2">
            {at > 0 && (
              <Button type="button" variant="secondary" onClick={() => setPage(at - 1)}>
                {t('pform.back')}
              </Button>
            )}
            <Button type="button" variant="primary" onClick={() => at < pages.length - 1 && setPage(at + 1)} aria-disabled={at === pages.length - 1}>
              {at < pages.length - 1 ? t('pform.next') : t('pform.send')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
