import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import type { WorkspaceDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { Button, Field, Input, Notice } from '../../ui/ui.js';

/** Gemeinsame Erstellung in Verwaltung und Arbeitsgruppen-Übersicht. */
export function CreateWorkspaceForm({ onCreated }: { onCreated?: () => void }) {
  const [name, setName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setLink(null);
    try {
      const r = await api.post<{ workspace: WorkspaceDto; acceptUrl?: string }>('/api/workspaces', {
        opId: newOpId(),
        name: name.trim(),
        ...(adminEmail.trim() ? { adminEmail: adminEmail.trim() } : {}),
      });
      setLink(r.acceptUrl ?? null);
      setName('');
      setAdminEmail('');
      void queryClient.invalidateQueries({ queryKey: keys.adminWorkspaces });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      // Einen einmaligen Einladungslink vor dem Schließen zum Kopieren stehen lassen.
      if (!r.acceptUrl) onCreated?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} className="space-y-4">
      <Field label={t('ws.name')}>
        <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
      </Field>
      <Field label={t('admin.adminEmail')}>
        <Input type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
      </Field>
      {error && <Notice kind="error">{error}</Notice>}
      {link && <Notice kind="success">{t('ws.inviteLink')} <code className="break-all text-xs">{link}</code></Notice>}
      <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>{t('admin.create')}</Button>
    </form>
  );
}
