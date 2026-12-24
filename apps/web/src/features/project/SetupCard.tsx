import '../../i18n/deLazy.js';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ProjectPlanDto, SetupStepDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { FirstStepHint } from './FirstStepHint.js';

/**
 * ADR 0121 (Review 0.111): Set up a template project as a targeted next step – each one leads directly there
 * (date/role/tools in the plan, publish form, turn on rule).
 */
export function SetupCard({ projectId, text, onPlan, onRules }: { projectId: string; text: string; onPlan: () => void; onRules: () => void }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['p', projectId, 'plan'], queryFn: () => api.get<ProjectPlanDto>(`/api/projects/${projectId}/plan`), staleTime: 10_000 });
  const key = `werft.firstStep.${projectId}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const [details, setDetails] = useState(false);
  const steps = q.data?.setup ?? [];
  if (hidden || !q.data) return null;
  // Template without furnishing steps: the quiet note as for everyone
  if (!steps.length) return <FirstStepHint projectId={projectId} text={text} />;
  const open = steps.filter((s) => !s.done);
  const hide = () => {
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* Only for this session */
    }
    setHidden(true);
  };
  // ADR 0249: all steps done – one calm line now, gone from the next visit on
  if (!open.length) {
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* Only for this session */
    }
    return (
      <p role="status" data-setup={0} data-first-step="" className="mb-3 inline-flex items-center gap-2 rounded-full bg-green-50 py-1 pr-1 pl-3 text-sm text-green-800 dark:bg-green-950/60 dark:text-green-300">
        <Check className="size-4" aria-hidden />
        {t('psetup.done')} · {t('psetup.progress', { done: steps.length, all: steps.length })}
        <button type="button" onClick={() => setHidden(true)} aria-label={t('firstStep.dismiss')} className="grid size-8 place-items-center rounded-full hover:bg-green-100 dark:hover:bg-green-900">
          ×
        </button>
      </p>
    );
  }
  const act = (s: SetupStepDto) => {
    if (s.kind === 'form') {
      void navigate({ to: '/p/$projectId/eingang', params: { projectId }, search: { formulare: '1' } });
    } else if (s.kind === 'rule') onRules();
    else onPlan();
  };
  return (
    <section aria-label={t('psetup.title')} data-setup={open.length} data-first-step="" className="mb-3 space-y-2 rounded-xl border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/5 px-3 py-2 text-sm">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1">
          <span className="font-medium">{open.length ? t('psetup.title') : t('psetup.done')}</span>
          <span className="text-zinc-600 dark:text-zinc-400"> · {t('psetup.progress', { done: steps.length - open.length, all: steps.length })}</span>
          {/* Static start instruction only as long as nothing is done */}
          {open.length === steps.length && <span className={`${details ? 'block' : 'hidden sm:block'} text-zinc-600 dark:text-zinc-400`}>{text}</span>}
        </p>
        {/* on the mobile phone says “Close” in the action line – the card remains compact, all targets 44 px */}
        <button type="button" onClick={hide} aria-label={t('firstStep.dismiss')} className={`${open.length > 0 ? 'hidden sm:grid' : 'grid'} size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800`}>
          ×
        </button>
      </div>
      {/* ADR 0132: compact on mobile – “Continuation” leads to the next step, details can be folded up */}
      {open.length > 0 && (
        <div className="flex gap-2 sm:hidden">
          <button type="button" onClick={() => act(open[0]!)} data-setup-continue="" className="min-h-11 rounded-lg bg-[var(--color-accent)] px-3 font-medium text-on-accent">
            {t('psetup.continue')}
          </button>
          <button type="button" onClick={() => setDetails((v) => !v)} aria-expanded={details} aria-controls={`setup-steps-${projectId}`} data-setup-details="" className="min-h-11 rounded-lg px-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
            {t(details ? 'psetup.less' : 'psetup.details')}
          </button>
          <button type="button" onClick={hide} aria-label={t('firstStep.dismiss')} className="ml-auto grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            ×
          </button>
        </div>
      )}
      {open.length > 0 && (
        <ul id={`setup-steps-${projectId}`} className={`${details ? 'flex' : 'hidden'} flex-wrap gap-2 sm:flex`}>
          {open.slice(0, 4).map((s) => (
            <li key={`${s.kind}:${s.key}`}>
              <button type="button" onClick={() => act(s)} data-setup-step={s.kind} className="min-h-11 rounded-lg border border-zinc-200 bg-white px-3 text-left hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800">
                {/* 0.131: Tool names via the common translation (the server provides identifiers) */}
                {t(`psetup.step.${s.kind}`, { label: s.kind === 'tools' ? s.label.split(', ').map((x) => t(`tools.${x}` as MessageKey)).join(', ') : s.label })}
              </button>
            </li>
          ))}
          {open.length > 4 && (
            <li>
              <button type="button" onClick={onPlan} className="min-h-11 rounded-lg px-3 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
                {t('psetup.more', { n: open.length - 4 })}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

