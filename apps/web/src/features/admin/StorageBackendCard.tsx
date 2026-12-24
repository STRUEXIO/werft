import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { StorageBackendDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';

const KEY = ['admin', 'storage-backend'] as const;

/**
 * ADR 0280: choose the file storage (volume or S3-compatible). The target is checked before it counts; keys are stored
 * encrypted and never shown again. Switching moves all files in the background – nothing is unavailable meanwhile.
 * When the operator set WERFT_S3_*, the storage is fixed and shown read-only.
 */
export function StorageBackendCard() {
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<StorageBackendDto>('/api/admin/storage-backend'),
    refetchInterval: (query) => (query.state.data?.move?.state === 'running' ? 2000 : false),
  });
  const d = q.data;
  const s3 = d?.active.kind === 's3' ? d.active : null;
  const [kind, setKind] = useState<'volume' | 's3' | null>(null);
  const [f, setF] = useState<Record<string, string | boolean> | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | 'retry' | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  if (!d) return null;
  const current = kind ?? d.active.kind;
  const form = f ?? { endpoint: s3?.endpoint ?? 'https://', region: s3?.region ?? 'eu-central-1', bucket: s3?.bucket ?? '', prefix: s3?.prefix ?? '', pathStyle: s3?.pathStyle ?? true, accessKeyId: s3?.accessKeyId ?? '', secretAccessKey: '', allowHttp: (s3?.endpoint ?? '').startsWith('http:') };
  const set = (k: string, v: string | boolean) => setF({ ...form, [k]: v });
  const target = () =>
    current === 'volume'
      ? { kind: 'volume' }
      : { kind: 's3', endpoint: form.endpoint, region: form.region, bucket: form.bucket, prefix: form.prefix, pathStyle: form.pathStyle, accessKeyId: form.accessKeyId, allowHttp: form.allowHttp, ...(form.secretAccessKey ? { secretAccessKey: form.secretAccessKey } : {}) };
  const fixed = d.origin === 'server';
  const running = d.move?.state === 'running';
  const changesPlace = current !== d.active.kind || (current === 's3' && (form.endpoint !== s3?.endpoint || form.bucket !== s3?.bucket || form.prefix !== s3?.prefix));

  async function check() {
    setBusy('check'); setResult(null);
    try {
      const r = await api.post<{ ok: boolean; detail: string | null }>('/api/admin/storage-backend/check', { target: target() });
      setResult({ ok: r.ok, text: r.ok ? t('sbackend.checkOk') : t('sbackend.checkFail', { detail: r.detail ?? '' }) });
    } catch (x) {
      setResult({ ok: false, text: x instanceof ApiError ? x.message : t('error.generic') });
    } finally { setBusy(null); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (changesPlace && !window.confirm(t('sbackend.confirm'))) return;
    setBusy('save'); setResult(null);
    try {
      await api.put('/api/admin/storage-backend', { opId: newOpId(), expectedVersion: d!.version, target: target() });
      setF(null); setKind(null);
      toast(t('sbackend.saved'));
      void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'storage'] });
    } catch (x) {
      setResult({ ok: false, text: x instanceof ApiError ? x.message : t('error.generic') });
      void q.refetch();
    } finally { setBusy(null); }
  }
  async function retry() {
    setBusy('retry');
    try { await api.post('/api/admin/storage-backend/retry', {}); void q.refetch(); }
    catch (x) { toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' }); }
    finally { setBusy(null); }
  }

  return (
    <Card>
      <form className="space-y-4" onSubmit={(e) => void save(e)} data-storage-backend="">
        <h2 className="text-lg font-semibold">{t('sbackend.title')}</h2>
        <p className="text-sm text-zinc-500">{t('sbackend.intro')}</p>
        {fixed && <Notice>{t('sbackend.fixed', { bucket: s3?.bucket ?? '', endpoint: s3?.endpoint ?? '' })}</Notice>}
        {d.move && (
          <Notice kind={d.move.state === 'failed' ? 'error' : d.move.state === 'done' ? 'success' : 'info'} data-storage-move={d.move.state}>
            <span className="block">{t(`sbackend.move.${d.move.state}` as 'sbackend.move.running', { from: t(`sbackend.kind.${d.move.from}` as 'sbackend.kind.volume'), to: t(`sbackend.kind.${d.move.to}` as 'sbackend.kind.volume') })}</span>
            <span className="block text-xs">{t('sbackend.moveCounts', { done: d.move.copied + d.move.skipped, total: d.move.total, failed: d.move.failed })}{d.move.finishedAt ? ` · ${formatWhen(d.move.finishedAt)}` : ''}</span>
            {d.move.detail && <span className="block text-xs">{d.move.detail}</span>}
            {d.move.state === 'failed' && <Button type="button" className="mt-2" busy={busy === 'retry'} onClick={() => void retry()}>{t('sbackend.retry')}</Button>}
            {d.move.state === 'done' && <span className="block text-xs">{t('sbackend.leftBehind')}</span>}
          </Notice>
        )}
        {!fixed && (
          <>
            <Field label={t('sbackend.kind')}>
              <Select value={current} disabled={running} onChange={(e) => { setKind(e.target.value as 'volume' | 's3'); setResult(null); }}>
                <option value="volume">{t('sbackend.kind.volume')}</option>
                <option value="s3">{t('sbackend.kind.s3')}</option>
              </Select>
            </Field>
            {current === 's3' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('sbackend.endpoint')} hint={t('sbackend.endpointHint')}><Input required value={String(form.endpoint)} onChange={(e) => set('endpoint', e.target.value)} /></Field>
                <Field label={t('sbackend.region')}><Input required value={String(form.region)} onChange={(e) => set('region', e.target.value)} /></Field>
                <Field label={t('sbackend.bucket')}><Input required value={String(form.bucket)} onChange={(e) => set('bucket', e.target.value)} /></Field>
                <Field label={t('sbackend.prefix')} hint={t('sbackend.prefixHint')}><Input value={String(form.prefix)} onChange={(e) => set('prefix', e.target.value)} /></Field>
                <Field label={t('sbackend.accessKey')}><Input required autoComplete="off" value={String(form.accessKeyId)} onChange={(e) => set('accessKeyId', e.target.value)} /></Field>
                <Field label={t('sbackend.secret')} hint={t(s3?.hasSecret ? 'sbackend.secretKeep' : 'sbackend.secretHint')}><Input type="password" autoComplete="new-password" required={!s3?.hasSecret} value={String(form.secretAccessKey)} onChange={(e) => set('secretAccessKey', e.target.value)} /></Field>
                <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="size-5" checked={!!form.pathStyle} onChange={(e) => set('pathStyle', e.target.checked)} />{t('sbackend.pathStyle')}</label>
                <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="size-5" checked={!!form.allowHttp} onChange={(e) => set('allowHttp', e.target.checked)} />{t('sbackend.allowHttp')}</label>
              </div>
            )}
            {changesPlace && <p className="text-xs text-zinc-500">{t('sbackend.moveHint')}</p>}
            {result && <Notice kind={result.ok ? 'success' : 'error'}>{result.text}</Notice>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" busy={busy === 'check'} disabled={running || !!busy} onClick={() => void check()}>{t('sbackend.check')}</Button>
              <Button type="submit" variant="primary" busy={busy === 'save'} disabled={running || !!busy}>{t('sbackend.save')}</Button>
            </div>
          </>
        )}
      </form>
    </Card>
  );
}
