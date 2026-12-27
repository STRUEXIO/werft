import { availableProviders, providerLabel } from './agentProviders.js';
import { RunnerInstall } from './RunnerInstall.js';
import { useState } from 'react';
import type { AgentAction, AgentPanel } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Button, Input } from '../../ui/ui.js';
import { blank, ProfileFields } from './AgentOverview.js';

type Pairing = { code: string; agentId: string };
type Props = {
  data: AgentPanel;
  probe: (target: string) => Promise<boolean>;
  pair: (fields: Partial<AgentAction>) => Promise<Pairing>;
  submit: (action: 'createApi' | 'confirm', fields: Partial<AgentAction>) => Promise<boolean>;
};

export function AgentSetup({ data, probe, pair, submit }: Props) {
  const [step, move] = useState(1);
  const [mode, choose] = useState<'runner' | 'api'>('runner');
  const [look, update] = useState(blank);
  const [name, rename] = useState('');
  const [instructions, write] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [test, record] = useState<{ target: string; ok: boolean }>();
  const [pairing, show] = useState<Pairing>();
  const [checked, check] = useState(false);
  const providers = availableProviders(data);
  const [target, setTarget] = useState(providers[0]?.target);
  const provider = providers.find((p) => p.target === target);
  const agent = data.agents.find((a) => a.id === pairing?.agentId);
  const fields = { ...look, name: name.trim() };
  const api = mode === 'api';
  async function perform(fn: () => Promise<void>) {
    wait(true);
    fail(false);
    try {
      await fn();
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  async function finish() {
    if (api && provider) {
      if (await submit('createApi', { ...fields, instructions, target: provider.target })) move(4);
    } else if (!pairing) show(await pair(fields));
    else if (agent && checked) await submit('confirm', { agentId: agent.id });
  }
  const done = step === 4 || agent?.confirmed;
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border border-violet-200 p-4 dark:border-violet-900">
      <h3 className="font-semibold">{t('agents.setup')}</h3>
      {!done && (
        <>
          <div className="flex gap-1" aria-hidden>
            {[1, 2, 3].map((i) => (
              <span key={i} className={'h-1 flex-1 rounded-full ' + (step >= i ? 'bg-violet-600' : 'bg-zinc-200')} />
            ))}
          </div>
          <strong aria-live="polite">
            {step} / 3 · {t(step === 1 ? 'agents.connection' : step === 2 ? 'agents.identity' : 'agents.reviewSetup')}
          </strong>
        </>
      )}
      {step === 3 && !api && <RunnerInstall locked={!!pairing} />}
      {done ? (
        <p role="status">{t(step === 4 ? 'agents.submitted' : agent?.online ? 'agents.ready' : 'agents.waitOnline', { name })}</p>
      ) : (
        <>
          {step === 1 && (
            <div className="grid grid-cols-2 gap-2">
              {(['runner', 'api'] as const).map((m) => (
                <Button
                  key={m}
                  type="button"
                  disabled={busy}
                  aria-pressed={mode === m}
                  variant={mode === m ? 'primary' : 'secondary'}
                  onClick={() => choose(m)}
                >
                  {t(`agents.${m}`)}
                </Button>
              ))}
            </div>
          )}
          {api && step === 1 && providers.length > 0 && (
            <label className="grid min-w-0 gap-1">
              {t('agents.destination')}
              <select
                className="min-h-11 min-w-0 w-full rounded-lg border bg-transparent px-2"
                value={target ?? ''}
                disabled={busy}
                onChange={(event) => {
                  setTarget(event.target.value);
                  record(undefined);
                  fail(false);
                }}
              >
                {!provider && <option value="">{t('agents.changed')}</option>}
                {providers.map((p) => (
                  <option key={p.target} value={p.target}>
                    {providerLabel(p)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {api && step === 1 && (
            <details>
              <summary className="cursor-pointer">{t('agents.localSetup')}</summary>
              <p className="my-2">{t('agents.localConfig')}</p>
              <code className="block break-all">WERFT_AGENT_LOCAL_URL=http://ollama:11434/v1</code>
              <code className="block break-all">WERFT_AGENT_LOCAL_MODELS=gemma3:1b,qwen3:4b</code>
            </details>
          )}
          {api && !provider && <p role="alert">{t('agents.unconfigured')}</p>}
          {api && provider && step !== 2 && (
            <div className="grid gap-2 break-words rounded-lg bg-zinc-50 p-3 dark:bg-zinc-800">
              <strong>{providerLabel(provider)}</strong>
              {step === 1 && (
                <>
                  {provider.local && <p>{t('agents.localNotice')}</p>}
                  <p>{t('agents.probeInfo')}</p>
                  {data.usage && <p>{t('agents.quota', data.usage)}</p>}
                  <Button
                    type="button"
                    disabled={busy || (!!data.usage && data.usage.used >= data.usage.limit)}
                    onClick={() =>
                      void perform(async () => {
                        record(undefined);
                        record({ target: provider.target, ok: await probe(provider.target) });
                      })
                    }
                  >
                    {t(busy ? 'agents.testing' : 'agents.probe')}
                  </Button>
                </>
              )}
              {test?.target === provider.target && <p role="status">{t(test.ok ? 'agents.probeOk' : 'agents.probeFail')}</p>}
            </div>
          )}
          {!api && step === 1 && <p>{t('agents.runnerInfo')}</p>}
          {step === 2 && (
            <>
              <label>
                {t('agents.name')}
                <Input className="w-full" placeholder={t('agents.name')} maxLength={64} value={name} onChange={(e) => rename(e.target.value)} />
              </label>
              <ProfileFields value={look} onChange={update} />
              {api && (
                <label className="grid gap-2">
                  {t('agents.instructions')}
                  <textarea
                    className="rounded-lg border bg-transparent p-3"
                    rows={4}
                    maxLength={1500}
                    placeholder={t('agents.example')}
                    value={instructions}
                    onChange={(e) => write(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          {step === 3 && (
            <>
              <div className="grid gap-1 break-words">
                <strong>
                  {fields.name} {look.role && '· ' + look.role}
                </strong>
                <p>{t(look.leadOnly ? 'agents.only' : 'agents.editors')}</p>
                {api && <p className="whitespace-pre-wrap">{instructions}</p>}
              </div>
              {pairing && (
                <div className="grid gap-2" aria-live="polite">
                  {agent?.expired ? (
                    <p>{t('agents.expired')}</p>
                  ) : agent?.fingerprint ? (
                    <>
                      <strong>
                        {agent.device} · <code>{agent.fingerprint}</code>
                      </strong>
                      <label>
                        <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} /> {t('agents.match')}
                      </label>
                    </>
                  ) : (
                    <>
                      <p>{t('agents.code')}</p>
                      <code className="select-all text-lg">{pairing.code}</code>
                    </>
                  )}
                </div>
              )}
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {step > 1 && !pairing && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  fail(false);
                  move(step - 1);
                }}
              >
                {t('agents.back')}
              </Button>
            )}
            {step < 3 ? (
              <Button
                type="button"
                variant="primary"
                disabled={busy || (api && !provider) || (step === 2 && (!fields.name || (api && !instructions.trim())))}
                onClick={() => {
                  fail(false);
                  move(step + 1);
                }}
              >
                {t('agents.next')}
              </Button>
            ) : (
              !agent?.expired && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy || (api && !provider) || (!!pairing && (!agent?.fingerprint || !checked))}
                  onClick={() => void perform(finish)}
                >
                  {t(api ? 'agents.createApi' : pairing ? 'agents.confirm' : 'agents.pair')}
                </Button>
              )
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{t('agents.error')}</p>}
    </section>
  );
}
