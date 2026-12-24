import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { JiraImportPreviewDto, JiraImportResultDto, MemberDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';

export function useJiraStatus() {
  return useQuery({ queryKey: ['jira-status'], queryFn: () => api.get<{ enabled: boolean }>('/api/jira/status'), staleTime: 5 * 60_000 });
}

/** F10 (ADR 0293): import a Jira project into this project (project lead) */
export function JiraImport({ projectId, members }: { projectId: string; members: { userId: string; name: string; role: string }[] }) {
  const [key, setKey] = useState('');
  const [done, setDone] = useState(false);
  const [preview, setPreview] = useState<JiraImportPreviewDto | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  async function look(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const p = await api.get<JiraImportPreviewDto>(`/api/projects/${projectId}/jira-import?project=${encodeURIComponent(key.trim())}${done ? '&done=1' : ''}`);
      setPreview(p);
      setMap(Object.fromEntries(p.people.map((x) => [x.key, x.suggestedUserId ?? ''])));
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await api.post<JiraImportResultDto>(`/api/projects/${projectId}/jira-import`, { opId: newOpId(), projectKey: preview.project.key, includeDone: done, memberMap: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v || null])) });
      toast(t('jira.imported', { n: r.tasks }), { kind: 'success' });
      setPreview(null);
      setKey('');
      void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  const own = members.filter((m) => m.role !== 'guest');
  return (
    <div className="sheet-surface space-y-3" data-jira-import="">
      <h3 className="text-sm font-semibold">{t('jira.importTitle')}</h3>
      <p className="text-xs text-zinc-500">{t('jira.importIntro')}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={look}>
        <Field label={t('jira.projectKey')}><Input value={key} onChange={(e) => { setKey(e.target.value); setPreview(null); }} placeholder="WEB" className="w-32" required data-jira-project="" /></Field>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={done} onChange={(e) => { setDone(e.target.checked); setPreview(null); }} />{t('jira.includeDone')}</label>
        <Button type="submit" busy={busy}>{t('jira.preview')}</Button>
      </form>
      {preview && (
        <div className="space-y-3" data-jira-preview="">
          <p className="text-sm">{t(preview.total > preview.limit ? 'jira.previewMore' : 'jira.previewCount', { name: preview.project.name, n: Math.min(preview.total, preview.limit), limit: preview.limit })}</p>
          <p className="text-xs text-zinc-500">{t('jira.previewStatuses', { list: preview.statuses.map((s) => `${s.name} (${s.count})`).join(', '), labels: preview.labels })}</p>
          {preview.people.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('jira.people')}</legend>
              {preview.people.map((p) => (
                <Field key={p.key} label={`${p.name}${p.email ? ` (${p.email})` : ''} · ${p.count}`}>
                  <Select value={map[p.key] ?? ''} onChange={(e) => setMap({ ...map, [p.key]: e.target.value })} data-jira-person={p.key}>
                    <option value="">{t('jira.personText')}</option>
                    {own.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                  </Select>
                </Field>
              ))}
            </fieldset>
          )}
          <Button variant="primary" busy={busy} onClick={() => void run()} data-jira-run="">{t('jira.run', { n: Math.min(preview.total, preview.limit) })}</Button>
        </div>
      )}
    </div>
  );
}
export type { MemberDto };
