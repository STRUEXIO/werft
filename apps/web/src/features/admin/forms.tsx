import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { keys, queryClient } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { Button, Notice } from '../../ui/ui.js';
import { FileDrop } from '../../ui/FileDrop.js';

/** Formulare bleiben bei Fehlern offen; Konflikte übernehmen nur die neue Basisversion. */
export function useSettingsSave(url: string, version: number | string, sensitive = false, onConflict?: (current: unknown) => void) {
  const [base, setBase] = useState(version),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState(false);
  const retry = useRef<{ body: string; opId: string } | null>(null);
  // Mehrere Formulare auf derselben Einstellung (SMTP, IMAP): neuer Stand nach dem Speichern des anderen übernehmen
  useEffect(() => { setBase(version); }, [version]);
  async function save<T extends { version?: number; updatedAt?: string }>(fields: Record<string, unknown>): Promise<T | undefined> {
    setBusy(true);
    setMessage('');
    const content = { expectedVersion: base, ...fields },
      bodyKey = JSON.stringify(content);
    const opId = retry.current?.body === bodyKey ? retry.current.opId : newOpId();
    retry.current = { body: bodyKey, opId };
    try {
      // SMTP-Zugangsdaten bleiben ausschließlich im Arbeitsspeicher, nie im lokalen Ausgangskorb.
      const result = sensitive
        ? await api.put<T>(url, { opId, ...content })
        : await outbox.enqueue<T>({ opId, kind: 'settings.save', projectId: 'settings', method: 'PUT', url, body: { opId, ...content } });
      setBase(result.version ?? result.updatedAt ?? base);
      retry.current = null;
      setError(false);
      setMessage(t('admin.saved'));
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
      void queryClient.invalidateQueries({ queryKey: ['appearance'] });
      void queryClient.invalidateQueries({ queryKey: keys.config });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      return result;
    } catch (err) {
      setError(true);
      if (err instanceof ApiError && err.code === 'version_conflict') {
        const current = err.body.current as { version?: number; updatedAt?: string } | undefined;
        setBase(current?.version ?? current?.updatedAt ?? base);
        retry.current = null;
        setMessage(t('ws.conflict'));
        onConflict?.(err.body.current);
      } else setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { save, busy, feedback: message ? <Notice kind={error ? 'error' : 'success'}>{message}</Notice> : null };
}

export function ImagePicker({ value, onChange, label = t('admin.logo'), hint = t('brand.logoHint'), dark, wide, compact }: { value: string | null; onChange: (v: string | null) => void; label?: string; hint?: string; dark?: boolean; compact?: boolean; /** ADR 0248: wide picture (cover) – up to 1200 px, compressed below the server limit */ wide?: boolean }) {
  const [error, setError] = useState('');
  async function select(file: File | undefined) {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5_000_000) {
      setError(t('profile.imageError'));
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (compact && (image.width / image.height < 2 / 3 || image.width / image.height > 1.5)) {
        setError(t('brand.workspaceIconShape'));
        return;
      }
      const draw = (edge: number, quality: number) => {
        const ratio = Math.min(1, edge / (wide ? image.width : Math.max(image.width, image.height)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * ratio));
        canvas.height = Math.max(1, Math.round(image.height * ratio));
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', quality);
      };
      if (!wide) onChange(draw(256, 0.85));
      else {
        let out = draw(1200, 0.8);
        for (const [edge, q] of [[1200, 0.65], [1000, 0.6], [800, 0.55], [640, 0.5]] as const) if (out.length > 180_000) out = draw(edge, q);
        onChange(out);
      }
    } catch {
      setError(t('profile.imageError'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return (
    <div className="space-y-2">
      <FileDrop label={label} hint={hint} accept="image/png,image/jpeg,image/webp" onFiles={files => void select(files[0])} />
      {value && (
        <div className="flex items-center gap-3">
          <img src={value} alt="" className={`${wide ? 'h-16 w-48 object-cover' : 'size-16 object-contain'} rounded-lg border ${dark ? 'border-zinc-700 bg-zinc-900' : 'border-zinc-200 bg-white'}`} />
          <Button type="button" variant="ghost" onClick={() => onChange(null)}>
            {t('profile.removeImage')}
          </Button>
        </div>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}
