import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, RotateCcw, Save } from 'lucide-react';
import type { PageVersionDetailDto, PageVersionDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { usePageVersions } from '../../platform/queries.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import type { CollabSession } from './collab.js';
import { restorePageVersion, saveVersion } from './docActions.js';
import { nameOr } from '../../platform/names.js';

/**
 * Versionen einer Seite (Paket P12): automatisch (spätestens alle 10 Minuten Schreibens), von Hand gesichert und
 * „vor Wiederherstellen“. Eine Version zeigt, was sich seitdem geändert hat (Zeilenvergleich); Wiederherstellen
 * sichert vorher den jetzigen Stand – der Rückweg bleibt immer offen.
 */
export function VersionsSheet({ projectId, pageId, names, onClose, session }: { projectId: string; pageId: string; names: Map<string, string>; onClose: () => void; session: CollabSession | null }) {
  const q = usePageVersions(projectId, pageId, true);
  const [picked, setPicked] = useState<PageVersionDto | null>(null);
  const [label, setLabel] = useState('');
  const [confirm, setConfirm] = useState(false);
  const detail = useQuery({
    queryKey: ['p', projectId, 'pageversion', pageId, picked?.id ?? ''],
    queryFn: () => api.get<PageVersionDetailDto>(`/api/pages/${pageId}/versions/${picked!.id}`),
    enabled: !!picked,
    staleTime: 0,
  });
  const who = (v: PageVersionDto) => v.authors.map((a) => nameOr(names, a)).join(', ');

  return (
    <Sheet open onClose={onClose} title={t('docs.versions')} wide>
      {!picked ? (
        <div className="space-y-4">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void (session?.flush() ?? Promise.resolve()).then(() => saveVersion(projectId, pageId, label.trim() || undefined));
              setLabel('');
            }}
          >
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder={t('docs.versionLabel')} aria-label={t('docs.versionLabel')} />
            <Button type="submit">
              <Save className="size-4" aria-hidden /> {t('docs.saveVersion')}
            </Button>
          </form>
          <p className="text-xs text-zinc-500">{t('docs.versionsHint')}</p>
          {!q.data && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
          {q.data && !q.data.items.length && <p className="text-sm text-zinc-500">{t('docs.noVersions')}</p>}
          <ol className="space-y-1">
            {q.data?.items.map((v) => (
              <li key={v.id}>
                <button type="button" onClick={() => setPicked(v)} className="min-h-11 w-full rounded-lg px-2 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <span className="block text-sm font-medium">
                    {t('docs.versionN', { n: v.number })}
                    {v.label ? ` – ${v.label}` : ''}
                    <span className="ml-2 text-xs font-normal text-zinc-500">{t(`docs.kind.${v.kind}` as MessageKey)}</span>
                  </span>
                  <span className="block text-xs text-zinc-500">
                    {formatWhen(v.createdAt)} · {who(v)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="space-y-3">
          <Button variant="ghost" onClick={() => setPicked(null)}>
            <ArrowLeft className="size-4" aria-hidden /> {t('docs.versionsBack')}
          </Button>
          <div>
            <p className="font-medium">
              {t('docs.versionN', { n: picked.number })}
              {picked.label ? ` – ${picked.label}` : ''}
            </p>
            <p className="text-xs text-zinc-500">
              {formatWhen(picked.createdAt)} · {who(picked)}
            </p>
          </div>
          <Button variant="primary" onClick={() => setConfirm(true)}>
            <RotateCcw className="size-4" aria-hidden /> {t('docs.versionRestore')}
          </Button>
          <h3 className="pt-2 text-sm font-medium">{t('docs.diffTitle')}</h3>
          <p className="text-xs text-zinc-500">{t('docs.diffHint')}</p>
          {!detail.data ? (
            <p className="text-sm text-zinc-500">{t('common.loading')}</p>
          ) : (
            <Diff before={detail.data.text} after={detail.data.currentText} />
          )}
          <ConfirmDialog
            open={confirm}
            onClose={() => setConfirm(false)}
            title={t('docs.versionRestore')}
            confirm={t('docs.versionRestore')}
            onConfirm={() => {
              restorePageVersion(projectId, pageId, picked);
              setConfirm(false);
              onClose();
            }}
          >
            {t('docs.versionRestoreHint', { n: picked.number })}
          </ConfirmDialog>
        </div>
      )}
    </Sheet>
  );
}

/** Zeilenvergleich (LCS); bei sehr langen Texten nur die geänderten Bereiche grob */
export function diffLines(a: string[], b: string[]): { kind: 'same' | 'del' | 'add'; text: string }[] {
  // Gleicher Anfang und gleiches Ende vorab abtrennen (übliche Änderungen sind lokal)
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) (endA--, endB--);
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const mid: { kind: 'same' | 'del' | 'add'; text: string }[] = [];
  if (x.length * y.length > 4_000_000) {
    mid.push(...x.map((text) => ({ kind: 'del' as const, text })), ...y.map((text) => ({ kind: 'add' as const, text })));
  } else {
    const n = x.length;
    const m = y.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) (mid.push({ kind: 'same', text: x[i]! }), i++, j++);
      else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) mid.push({ kind: 'del', text: x[i++]! });
      else mid.push({ kind: 'add', text: y[j++]! });
    }
    while (i < n) mid.push({ kind: 'del', text: x[i++]! });
    while (j < m) mid.push({ kind: 'add', text: y[j++]! });
  }
  return [...a.slice(0, start).map((text) => ({ kind: 'same' as const, text })), ...mid, ...a.slice(endA).map((text) => ({ kind: 'same' as const, text }))];
}

function Diff({ before, after }: { before: string; after: string }) {
  const rows = diffLines(before ? before.split('\n') : [], after ? after.split('\n') : []);
  if (!rows.some((r) => r.kind !== 'same')) return <p className="text-sm text-zinc-500">{t('docs.diffNone')}</p>;
  // Unveränderte Bereiche kürzen: nur je eine Zeile Kontext um Änderungen
  const keep = rows.map((r, i) => r.kind !== 'same' || rows[i - 1]?.kind !== 'same' || rows[i + 1]?.kind !== 'same');
  return (
    <div className="relative overflow-x-auto rounded-lg border border-zinc-200 font-mono text-xs dark:border-zinc-800">
      {rows.map((r, i) =>
        keep[i] ? (
          <div
            key={i}
            className={`px-2 py-0.5 whitespace-pre-wrap ${r.kind === 'del' ? 'bg-red-50 text-red-900 line-through decoration-red-400 dark:bg-red-950/40 dark:text-red-200' : r.kind === 'add' ? 'bg-green-50 text-green-900 dark:bg-green-950/40 dark:text-green-200' : 'text-zinc-500'}`}
          >
            <span aria-hidden className="mr-2 select-none">
              {r.kind === 'del' ? '−' : r.kind === 'add' ? '+' : ' '}
            </span>
            <span className="sr-only">{r.kind === 'del' ? t('docs.diffDel') : r.kind === 'add' ? t('docs.diffAdd') : ''}</span>
            {r.text || ' '}
          </div>
        ) : keep[i - 1] ? (
          <div key={i} className="px-2 py-0.5 text-zinc-400" aria-hidden>
            ⋯
          </div>
        ) : null,
      )}
    </div>
  );
}
