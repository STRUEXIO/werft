import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiFormDto, AiStatusDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button, Notice } from '../../ui/ui.js';
import { modelOf } from './aiModel.js';

type Draft = Omit<AiFormDto, 'model' | 'host'>;

/** ADR 0311: form drafted from a description – preview first, then created as a draft (never opened automatically) */
export function AiFormDraft({ projectId, status, onCreate, onClose }: { projectId: string; status: AiStatusDto; onCreate: (d: Draft) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [r, setR] = useState<AiFormDto | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      setR(await api.post<AiFormDto>(`/api/projects/${projectId}/ai/form`, { description: text.trim() }));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    if (!r) return;
    const { model: _m, host: _h, ...d } = r;
    setBusy(true);
    try {
      await onCreate(d);
      onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-ai-form="">
      <Notice kind="info"><span data-ai-host="">{t('aiForm.notice', { host: status.host ?? '', model: modelOf(status, 'writing') })}</span></Notice>
      <label className="block text-sm font-medium" htmlFor="ai-form-text">{t('aiForm.label')}</label>
      <textarea id="ai-form-text" value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" placeholder={t('aiForm.placeholder')} data-ai-form-text="" />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy && !r} disabled={text.trim().length < 10} onClick={() => void run()} data-ai-form-run=""><Sparkles className="size-4" aria-hidden />{t(r ? 'aiForm.again' : 'aiForm.run')}</Button>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      </div>
      {r && (
        <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900" data-ai-form-result="">
          <p className="font-medium">{r.title}</p>
          {r.intro && <p className="text-zinc-600 dark:text-zinc-300">{r.intro}</p>}
          <ol className="list-decimal space-y-1 pl-6">
            {r.fields.map((f) => (
              <li key={f.key} className={f.kind === 'section' ? 'font-semibold' : undefined}>
                {f.label}
                <span className="text-xs text-zinc-500">
                  {' · '}{t(`forms.kind.${f.kind}` as MessageKey)}
                  {f.required && f.kind !== 'consent' ? ` · ${t('aiForm.required')}` : ''}
                  {f.options?.length ? ` · ${f.options.join(', ')}` : ''}
                  {f.showIf ? ` · ${t('aiForm.conditional')}` : ''}
                </span>
              </li>
            ))}
          </ol>
          <p className="text-xs text-zinc-500">{t('aiForm.check')}</p>
          <Button variant="primary" busy={busy} onClick={() => void create()} data-ai-form-create="">{t('aiForm.create')}</Button>
          <p className="text-xs text-zinc-500">{t('ai.madeBy', { model: r.model })}</p>
        </div>
      )}
    </div>
  );
}
