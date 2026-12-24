import { ReplySetting } from '../project/fromComment.js';
import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@werft/domain';
import type { InstanceLimits, StorageDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Notice } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { StorageBackendCard } from './StorageBackendCard.js';

/**
 * 0.154 (ADR 0156): wirksame Grenzen mit Herkunft („Servervorgabe“ / „Instanz“), Speicherverbrauch, Aufbewahrung,
 * Vorgaben für neue Freigabelinks und Sicherungsstatus. Servervorgaben sind schreibgeschützt und harte Obergrenzen.
 */
const KEY = ['admin', 'storage'] as const;
export const useStorage = () => useQuery({ queryKey: KEY, queryFn: () => api.get<StorageDto>('/api/admin/storage') });

const Origin = ({ o }: { o: 'server' | 'instance' }) => (
  <span className={`rounded px-2 py-0.5 text-xs font-medium ${o === 'server' ? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100'}`} data-origin={o}>
    {t(`limits.origin.${o}` as 'limits.origin.server')}
  </span>
);

function Row({ label, value, origin, hint }: { label: string; value: React.ReactNode; origin?: 'server' | 'instance'; hint?: string }) {
  return (
    <div className="grid gap-1 border-b border-zinc-100 py-2 last:border-0 sm:grid-cols-[14rem_minmax(0,1fr)] dark:border-zinc-800">
      <dt className="text-sm text-zinc-600 dark:text-zinc-400">{label}</dt>
      <dd className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium tabular-nums">{value}</span>
        {origin && <Origin o={origin} />}
        {hint && <span className="basis-full text-xs text-zinc-500">{hint}</span>}
      </dd>
    </div>
  );
}

/** Speichern eines Teils der Grenzen – Konflikt (anderer Stand) lädt neu und sagt es */
export function useSaveLimits() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(version: number, limits: Partial<InstanceLimits>) {
    setBusy(true);
    setError('');
    try {
      await api.put<StorageDto>('/api/admin/limits', { opId: newOpId(), expectedVersion: version, limits });
      toast(t('limits.saved'), { kind: 'success' });
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'version_conflict' ? t('limits.conflict') : (e as Error).message);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'instance'] });
    }
  }
  return { busy, error, save };
}

const intOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
const valid = (v: number | null, max: number) => v === null || (Number.isInteger(v) && v >= 1 && v <= max);

/* ---------- Allgemeines: Zeitzone, Aufbewahrung ---------- */
export function GeneralFacts() {
  const q = useStorage();
  const s = q.data;
  const [days, setDays] = useState<string | null>(null);
  const save = useSaveLimits();
  if (!s) return q.error ? <Notice kind="error">{q.error.message}</Notice> : <ViewSkeleton kind="cards" />;
  const value = days ?? (s.retention.instanceDays ? String(s.retention.instanceDays) : '');
  const n = intOrNull(value);
  const next = n ?? s.retention.serverDays;
  const shorter = next < s.retention.effectiveDays;
  const earliest = new Date(Date.now() + next * 86_400_000).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const total = s.retention.inTrash.files + s.retention.inTrash.attachments + s.retention.inTrash.pages + s.retention.inTrash.projects;
  return (
    <div className="space-y-6" data-general-facts="">
      <Card>
        <h2 className="text-lg font-semibold">{t('limits.zoneTitle')}</h2>
        <dl className="mt-2">
          <Row label={t('limits.zone')} value={s.timeZone.value} origin="server" hint={t('limits.zoneHint')} />
        </dl>
      </Card>
      <Card>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid(n, 3650)) void save.save(s.version, { trashDays: n });
          }}
          data-retention-form=""
        >
          <h2 className="text-lg font-semibold">{t('limits.retentionTitle')}</h2>
          <dl>
            <Row label={t('limits.retentionNow')} value={t('limits.days', { n: s.retention.effectiveDays })} origin={s.retention.origin} hint={s.retention.protectedDays && s.retention.protectedUntil ? t('limits.retentionTransition', { prev: s.retention.protectedDays, date: new Date(s.retention.protectedUntil).toLocaleDateString(locale) }) : undefined} />
            <Row label={t('limits.retentionServer')} value={t('limits.days', { n: s.retention.serverDays })} origin="server" />
            <Row label={t('limits.inTrash')} value={t('limits.inTrashValue', { ...s.retention.inTrash, total })} />
          </dl>
          <Field label={t('limits.retentionInstance')} hint={t('limits.retentionHint')} error={valid(n, 3650) ? undefined : t('limits.invalid')}>
            <Input type="number" inputMode="numeric" min={1} max={3650} value={value} placeholder={String(s.retention.serverDays)} onChange={(e) => setDays(e.target.value)} className="max-w-40" data-retention-days="" />
          </Field>
          {shorter && total > 0 && (
            <Notice kind="info" data-retention-preview="">
              {t('limits.retentionPreview', { n: total, days: next, date: earliest })}
            </Notice>
          )}
          {save.error && <Notice kind="error">{save.error}</Notice>}
          <Button type="submit" variant="primary" busy={save.busy} disabled={!valid(n, 3650) || n === (s.retention.instanceDays ?? null)}>
            {t('common.save')}
          </Button>
        </form>
      </Card>
    </div>
  );
}

/* ---------- Dateien und Speicher ---------- */
export function StoragePanel() {
  const q = useStorage();
  const s = q.data;
  const [mb, setMb] = useState<string | null>(null);
  const save = useSaveLimits();
  if (!s) return q.error ? <Notice kind="error">{q.error.message}</Notice> : <ViewSkeleton kind="cards" />;
  const value = mb ?? (s.upload.instanceMb ? String(s.upload.instanceMb) : '');
  const n = intOrNull(value);
  const tooHigh = n !== null && n > s.upload.serverMb;
  const u = s.usage;
  const stored = u.currentBytes + u.olderBytes + u.trashBytes + u.attachmentsBytes + u.pageAssetsBytes;
  return (
    <div className="space-y-6" data-storage-panel="">
      <Card>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid(n, 100_000) && !tooHigh) void save.save(s.version, { maxUploadMb: n });
          }}
        >
          <h2 className="text-lg font-semibold">{t('limits.uploadTitle')}</h2>
          <dl>
            <Row label={t('limits.uploadEffective')} value={`${s.upload.effectiveMb} MB`} origin={s.upload.origin} hint={t('limits.proxyUnknown')} />
            <Row label={t('limits.uploadServer')} value={`${s.upload.serverMb} MB`} origin="server" hint={t('limits.uploadServerHint')} />
          </dl>
          <Field label={t('limits.uploadInstance')} hint={t('limits.uploadInstanceHint', { mb: s.upload.serverMb })} error={tooHigh ? t('limits.tooHigh', { mb: s.upload.serverMb }) : valid(n, 100_000) ? undefined : t('limits.invalid')}>
            <Input type="number" inputMode="numeric" min={1} max={s.upload.serverMb} value={value} placeholder={String(s.upload.serverMb)} onChange={(e) => setMb(e.target.value)} className="max-w-40" data-upload-limit="" />
          </Field>
          {save.error && <Notice kind="error">{save.error}</Notice>}
          <Button type="submit" variant="primary" busy={save.busy} disabled={!valid(n, 100_000) || tooHigh || n === (s.upload.instanceMb ?? null)}>
            {t('common.save')}
          </Button>
          <p className="text-xs text-zinc-500">{t('limits.lowerKeeps')}</p>
        </form>
      </Card>
      <Card>
        <h2 className="text-lg font-semibold">{t('limits.pathsTitle')}</h2>
        <dl className="mt-2" data-upload-paths="">
          {s.paths.map((p) => (
            <Row key={p.key} label={t(`limits.path.${p.key}` as 'limits.path.files')} value={`${p.maxMb} MB${p.note ? ` · ${p.note}` : ''}`} origin="server" />
          ))}
          <Row label={t('limits.formTypes')} value={s.forms.types.join(', ')} origin="server" hint={t('limits.formHint')} />
        </dl>
      </Card>
      <Card>
        <h2 className="text-lg font-semibold">{t('limits.previewTitle')}</h2>
        <dl className="mt-2">
          <Row label={t('limits.previewState')} value={s.preview.enabled ? t('limits.previewOn') : t('limits.previewOff')} origin="server" hint={t('limits.previewFallback')} />
          <Row label={t('limits.previewMax')} value={t('limits.previewMaxValue', { mb: s.preview.maxMb, pages: s.preview.maxPages, s: s.preview.timeoutS })} origin="server" />
        </dl>
      </Card>
      <Card>
        <h2 className="text-lg font-semibold">{t('limits.usageTitle')}</h2>
        <dl className="mt-2" data-storage-usage="">
          <Row label={t('limits.usageTotal')} value={formatBytes(stored)} hint={t('limits.usageCounts', { files: u.files, versions: u.versions })} />
          <Row label={t('limits.usageCurrent')} value={formatBytes(u.currentBytes)} />
          <Row label={t('limits.usageOlder')} value={formatBytes(u.olderBytes)} />
          <Row label={t('limits.usageTrash')} value={formatBytes(u.trashBytes)} />
          <Row label={t('limits.usageAttachments')} value={formatBytes(u.attachmentsBytes)} />
          <Row label={t('limits.usageAssets')} value={formatBytes(u.pageAssetsBytes)} />
          <Row label={t('limits.backend')} value={s.backend?.kind === 's3' ? t('limits.backendS3', { endpoint: s.backend.endpoint, bucket: s.backend.bucket }) : t('limits.backendVolume')} />
          <Row label={t('limits.disk')} value={s.disk ? t('limits.diskValue', { free: formatBytes(s.disk.freeBytes), total: formatBytes(s.disk.totalBytes) }) : t('limits.diskUnknown')} />
        </dl>
        <p className="mt-2 text-xs text-zinc-500">{t('limits.quotaNote')}</p>
      </Card>
      <StorageBackendCard />
    </div>
  );
}

/* ---------- ADR 0215: Vorgabe „Im Verlauf antworten“ bei Aufgaben aus Kommentaren ---------- */
export function CommentTaskDefault() {
  const s = useStorage().data;
  const save = useSaveLimits();
  if (!s) return null;
  return (
    <Card>
      <div className="space-y-4" data-admin-comment-task="">
        <h2 className="text-lg font-semibold">{t('ctask.setting.title')}</h2>
        <ReplySetting value={s.comments.taskReply ?? false} busy={save.busy} onChange={(v) => void save.save(s.version, { commentTaskReply: v })} />
        {save.error && <Notice kind="error">{save.error}</Notice>}
      </div>
    </Card>
  );
}

/* ---------- Externe Zugriffe: Vorgaben für neue Freigabelinks ---------- */
export function ShareDefaults() {
  const q = useStorage();
  const s = q.data;
  const [def, setDef] = useState<string | null>(null);
  const [max, setMax] = useState<string | null>(null);
  const save = useSaveLimits();
  if (!s) return null;
  const d = intOrNull(def ?? (s.shares.defaultDays ? String(s.shares.defaultDays) : ''));
  const m = intOrNull(max ?? (s.shares.maxDays ? String(s.shares.maxDays) : ''));
  const bad = !valid(d, 3650) || !valid(m, 3650) || (d !== null && m !== null && d > m);
  return (
    <Card>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!bad) void save.save(s.version, { shareDefaultDays: d, shareMaxDays: m });
        }}
        data-share-defaults=""
      >
        <h2 className="text-lg font-semibold">{t('limits.sharesTitle')}</h2>
        <p className="text-sm text-zinc-500">{t('limits.sharesIntro')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('limits.shareDefault')} hint={t('limits.shareEmpty')}>
            <Input type="number" inputMode="numeric" min={1} max={3650} value={def ?? (s.shares.defaultDays ? String(s.shares.defaultDays) : '')} onChange={(e) => setDef(e.target.value)} data-share-default="" />
          </Field>
          <Field label={t('limits.shareMax')} hint={t('limits.shareEmpty')} error={d !== null && m !== null && d > m ? t('limits.shareOrder') : undefined}>
            <Input type="number" inputMode="numeric" min={1} max={3650} value={max ?? (s.shares.maxDays ? String(s.shares.maxDays) : '')} onChange={(e) => setMax(e.target.value)} data-share-max="" />
          </Field>
        </div>
        {save.error && <Notice kind="error">{save.error}</Notice>}
        <Button type="submit" variant="primary" busy={save.busy} disabled={bad}>
          {t('common.save')}
        </Button>
      </form>
    </Card>
  );
}

/* ---------- Betrieb: Sicherung ---------- */
export function BackupCard() {
  const s = useStorage().data;
  if (!s) return null;
  const b = s.backup;
  return (
    <Card>
      <div className="space-y-2" data-backup={b.state}>
        <h2 className="text-lg font-semibold">{t('limits.backupTitle')}</h2>
        <p className={`text-sm font-medium ${b.state === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : b.state === 'unmonitored' ? 'text-zinc-600 dark:text-zinc-300' : 'text-red-700 dark:text-red-400'}`}>
          {t(`limits.backup.${b.state}` as 'limits.backup.ok', { at: b.at ? new Date(b.at).toLocaleString(locale) : '–' })}
        </p>
        {b.detail && <p className="text-xs text-zinc-500">{b.detail}</p>}
        <p className="text-xs text-zinc-500">{b.state === 'unmonitored' ? t('limits.backupHowTo') : t('limits.backupNext')}</p>
        <p className="text-xs text-zinc-500">{t('limits.exportNoBackup')}</p>
      </div>
    </Card>
  );
}
