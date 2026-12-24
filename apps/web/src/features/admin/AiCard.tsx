import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AI_USES, type AiConfigDto, type AiKind, type AiModels, type AiModelsListDto } from '@werft/contracts';
import { Info, RefreshCw } from 'lucide-react';
import { ModelBadge, ModelGuideSheet } from './AiModelGuide.js';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Select } from '../../ui/ui.js';

const KEY = ['admin', 'integrations', 'ai'];
const KINDS: AiKind[] = ['openai', 'azure', 'anthropic'];

/** F15 (ADR 0294): AI endpoint of the instance (off until set up) */
export function AiCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<AiConfigDto>('/api/admin/integrations/ai') });
  const d = q.data;
  const [kind, setKind] = useState<AiKind>('openai');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<AiModels>({});
  const [key, setKey] = useState('');
  const [noKey, setNoKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<string[] | null>(null);
  const [listNote, setListNote] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [listing, setListing] = useState(false);
  const [guide, setGuide] = useState(false);
  const [autoLoaded, setAutoLoaded] = useState(false);
  useEffect(() => {
    if (d) {
      setKind(d.kind ?? 'openai');
      setUrl(d.baseUrl ?? '');
      setModel(d.model ?? '');
      setModels(d.models ?? {});
      setNoKey(d.configured && !d.hasKey);
    }
  }, [d]);
  // ADR 0331: mit gespeicherter Schnittstelle die Modelle einmal von selbst abrufen
  useEffect(() => {
    if (d?.configured && d.baseUrl && d.kind && !autoLoaded) {
      setAutoLoaded(true);
      void loadModels(d.kind, d.baseUrl, null, true);
    }
  }, [d, autoLoaded]);
  async function loadModels(k: AiKind, base: string, apiKey: string | null | undefined, quiet = false) {
    if (!base.trim()) return;
    setListing(true);
    try {
      const r = await api.post<AiModelsListDto>('/api/admin/integrations/ai/models', { kind: k, baseUrl: base.trim(), ...(apiKey !== undefined && apiKey !== null ? { apiKey } : {}) });
      setAvailable(r.models);
      setListNote(r.unsupported ? { kind: 'info', text: t('aiModel.azure') } : r.models.length ? null : { kind: 'info', text: t('aiModel.none') });
    } catch (x) {
      setAvailable(null);
      if (!quiet) setListNote({ kind: 'error', text: x instanceof ApiError ? x.message : t('error.generic') });
    } finally {
      setListing(false);
    }
  }
  if (!d) return null;
  async function run(fn: () => Promise<AiConfigDto>, ok: string) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await fn());
      void queryClient.invalidateQueries({ predicate: (x) => x.queryKey[2] === 'ai' });
      setKey('');
      toast(ok);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    void run(() => api.put<AiConfigDto>('/api/admin/integrations/ai', { opId: newOpId(), kind, baseUrl: url.trim(), model: model.trim(), models: Object.fromEntries(AI_USES.map((u) => [u, models[u]?.trim() ?? ''])), ...(noKey ? { apiKey: '' } : key.trim() ? { apiKey: key.trim() } : {}) }), t('aiAdm.saved'));
  }
  return (
    <Card>
      <form className="space-y-4" onSubmit={save} data-ai-config={d.configured ? 'on' : 'off'}>
        <div>
          <h2 className="text-lg font-semibold">{t('aiAdm.title')}</h2>
          <p className="text-sm text-zinc-500">{t('aiAdm.intro')}</p>
        </div>
        {d.configured && d.setAt && <p className="text-sm" data-ai-state="">{t('aiAdm.state', { model: d.model ?? '', when: formatWhen(d.setAt) })}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('aiAdm.kind')}>
            <Select className="w-full" value={kind} onChange={(e) => setKind(e.target.value as AiKind)} data-ai-kind="">
              {KINDS.map((k) => <option key={k} value={k}>{t(`aiAdm.kind.${k}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t('aiAdm.url')} hint={t(`aiAdm.urlHint.${kind}` as MessageKey)}><Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required data-ai-url="" /></Field>
          <Field label={t('aiAdm.model')} hint={t('aiAdm.modelHint')}>
            <Input value={model} onChange={(e) => setModel(e.target.value)} required list="ai-model-list" autoComplete="off" data-ai-model="" />
            <ModelBadge model={model} />
          </Field>
          <Field label={t('aiAdm.key')} hint={d.hasKey ? t('aiAdm.keyKept') : undefined}>
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} disabled={noKey} data-ai-key="" />
          </Field>
        </div>
        <datalist id="ai-model-list">{(available ?? []).map((m) => <option key={m} value={m} />)}</datalist>
        <div className="flex flex-wrap items-center gap-2" data-ai-models-bar="">
          <Button type="button" busy={listing} onClick={() => void loadModels(kind, url, noKey ? '' : key.trim() || null)} data-ai-fetch="">
            <RefreshCw className="size-4" aria-hidden /> {t('aiModel.fetch')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setGuide(true)} data-ai-guide="">
            <Info className="size-4" aria-hidden /> {t('aiModel.open')}
          </Button>
          {available && available.length > 0 && <span className="text-xs text-zinc-500" data-ai-models-count="">{t('aiModel.found', { n: available.length })}</span>}
        </div>
        {listNote && <p className={`text-sm ${listNote.kind === 'error' ? 'text-red-700 dark:text-red-400' : 'text-zinc-500'}`} data-ai-models-note="">{listNote.text}</p>}
        <details className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" open={Object.keys(d.models ?? {}).length > 0} data-ai-models="">
          <summary className="cursor-pointer text-sm font-medium">{t('aiAdm.models')}</summary>
          <p className="mt-2 text-xs text-zinc-500">{t('aiAdm.modelsIntro')}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {AI_USES.map((u) => (
              <Field key={u} label={t(`aiAdm.use.${u}` as MessageKey)} hint={t(`aiAdm.useHint.${u}` as MessageKey)}>
                <Input value={models[u] ?? ''} placeholder={model || t('aiAdm.useDefault')} list="ai-model-list" autoComplete="off" onChange={(e) => setModels((m) => ({ ...m, [u]: e.target.value }))} data-ai-use={u} />
                <ModelBadge model={models[u]?.trim() || model} use={u} />
              </Field>
            ))}
          </div>
        </details>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={noKey} onChange={(e) => setNoKey(e.target.checked)} />{t('aiAdm.noKey')}</label>
        <p className="text-xs text-zinc-500">{t('aiAdm.privacy')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy}>{t('aiAdm.save')}</Button>
          {d.configured && <Button type="button" busy={busy} onClick={() => void run(() => api.del<AiConfigDto>('/api/admin/integrations/ai', { opId: newOpId() }), t('aiAdm.removed'))}>{t('aiAdm.remove')}</Button>}
        </div>
      </form>
      {guide && <ModelGuideSheet models={available} onClose={() => setGuide(false)} />}
    </Card>
  );
}
