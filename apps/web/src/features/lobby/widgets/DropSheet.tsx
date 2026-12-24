import '../../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import type { FileUploadResultDto, LobbyDropSuggestDto, ProjectCardDto, TaskDto } from '@werft/contracts';
import { locale, t } from '../../../i18n/index.js';
import { api, ApiError, newOpId } from '../../../platform/api.js';
import { queryClient, useFolderContent, useProjectCards } from '../../../platform/queries.js';
import { toast } from '../../../platform/toast.js';
import { Sheet } from '../../../ui/Sheet.js';
import { Button, Field, Notice, Select } from '../../../ui/ui.js';
import { useAiStatus } from '../../ai/useAi.js';

type Then = 'store' | 'tasks' | 'ai';
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`);
const stem = (name: string) => name.replace(/\.[^.]{1,6}$/, '').replace(/[_-]+/g, ' ').trim() || name;

/** Gleicher Weg wie in der Ablage; gibt es den Namen schon, bleiben beide Dateien erhalten */
async function upload(projectId: string, folderId: string | null, file: File, same?: 'new'): Promise<FileUploadResultDto> {
  const res = await fetch(`/api/projects/${projectId}/files?opId=${newOpId()}${folderId ? `&folder=${folderId}` : ''}${same ? `&same=${same}` : ''}`, {
    method: 'POST',
    headers: { 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  const body = (await res.json().catch(() => null)) as (FileUploadResultDto & { code?: string; message?: string }) | null;
  if (res.status === 409 && body?.code === 'same_name' && !same) return upload(projectId, folderId, file, 'new');
  if (!res.ok || !body?.file) throw new Error(body?.message ?? t('lw.drop.failed'));
  return body;
}

/**
 * ADR 0332: Dateien aus der Lobby ablegen – erst fragen, wohin (Projekt, Ordner) und ob daraus etwas entstehen soll
 * (je Datei eine Aufgabe, mit KI verstehen). Die Dateien bleiben bis dahin nur im Browser.
 */
export function DropSheet({ workspaceId, files, onClose, projectId: fixed }: { workspaceId: string; files: File[]; onClose: () => void; /** ADR 0334: in der Projektübersicht fest */ projectId?: string }) {
  const navigate = useNavigate();
  const cards = useProjectCards(workspaceId);
  const targets = (cards.data?.items ?? []).filter((p: ProjectCardDto) => !p.template && !p.archived && p.role !== 'guest' && (!p.tools || p.tools.includes('files')));
  const [projectId, setProjectId] = useState(fixed ?? '');
  const [folderId, setFolderId] = useState('');
  const [then, setThen] = useState<Then>('store');
  const [hint, setHint] = useState<{ reason: string | null; ai: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folders = useFolderContent(projectId, null);
  const ai = useAiStatus(projectId, !!projectId);

  // Vorschlag: Projekt nach Dateinamen (mit KI, sonst nach gleichen Wörtern)
  useEffect(() => {
    if (fixed) return;
    let off = false;
    void api
      .post<LobbyDropSuggestDto>(`/api/workspaces/${workspaceId}/lobby/drop-suggest`, { names: files.map((f) => f.name.slice(0, 200)) })
      .then((s) => {
        if (off || !s.projectId) return;
        setProjectId((cur) => cur || s.projectId!);
        setHint({ reason: s.reason, ai: !!s.model });
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [workspaceId, files, fixed]);
  useEffect(() => {
    if (!projectId && targets.length === 1) setProjectId(targets[0]!.id);
  }, [targets, projectId]);
  useEffect(() => setFolderId(''), [projectId]);
  const locked = !!fixed;
  useEffect(() => {
    if (then === 'ai' && !ai.data?.enabled) setThen('store');
  }, [ai.data?.enabled, then]);

  async function go() {
    if (!projectId) return;
    setBusy(true);
    setError(null);
    const name = targets.find((p) => p.id === projectId)?.name ?? '';
    try {
      const done: FileUploadResultDto[] = [];
      for (const f of files) done.push(await upload(projectId, folderId || null, f));
      void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'files'] });
      if (then === 'tasks') {
        for (const r of done) {
          const task = await api.post<TaskDto>(`/api/projects/${projectId}/tasks`, { opId: newOpId(), title: stem(r.file.name).slice(0, 200) });
          await api.put(`/api/files/${r.file.id}/links`, { opId: newOpId(), taskId: task.id, on: true });
        }
        void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId, 'lobby', 'tasks'] });
        toast(t('lw.drop.doneTasks', { n: done.length, project: name }), { kind: 'success' });
      } else toast(t('lw.drop.done', { n: done.length, project: name }), { kind: 'success' });
      onClose();
      if (then === 'ai') void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ordner: folderId || undefined, datei: done[0]!.file.id } });
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : t('error.generic'));
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={t('lw.drop.title', { n: files.length })}>
      <div className="space-y-4 text-sm" data-lw-drop-sheet="">
        <ul className="space-y-1 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-800/50">
          {files.map((f, i) => (
            <li key={i} className="flex gap-2">
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="shrink-0 text-xs text-zinc-500">{size(f.size)}</span>
            </li>
          ))}
        </ul>
        {cards.data && !targets.length && <Notice>{t('lw.drop.noProject')}</Notice>}
        {targets.length > 0 && (
          <>
            {!locked && <Field label={t('lw.drop.project')}>
              <Select className="w-full" value={projectId} onChange={(e) => (setProjectId(e.target.value), setHint(null))} data-lw-drop-project="">
                <option value="">{t('lw.drop.pick')}</option>
                {targets.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </Field>}
            {hint && projectId && (
              <p className="flex items-start gap-2 text-xs text-zinc-500" data-lw-drop-hint="">
                {hint.ai && <Sparkles className="mt-0.5 size-3 shrink-0 text-violet-600" aria-hidden />}
                {hint.ai ? t('lw.drop.suggestedAi', { reason: hint.reason ?? '' }) : t('lw.drop.suggested')}
              </p>
            )}
            {projectId && (folders.data?.folders.length ?? 0) > 0 && (
              <Field label={t('lw.drop.folder')}>
                <Select className="w-full" value={folderId} onChange={(e) => setFolderId(e.target.value)} data-lw-drop-folder="">
                  <option value="">{t('lw.drop.root')}</option>
                  {folders.data!.folders.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </Select>
              </Field>
            )}
            <fieldset className="space-y-1">
              <legend className="mb-1 font-medium">{t('lw.drop.then')}</legend>
              {(['store', 'tasks', 'ai'] as const).map((v) => {
                const off = v === 'ai' && !ai.data?.enabled;
                if (off && !projectId) return null;
                return (
                  <label key={v} className={`flex min-h-11 items-center gap-2 ${off ? 'text-zinc-400' : ''}`}>
                    <input type="radio" name="lw-then" className="size-4" checked={then === v} disabled={off} onChange={() => setThen(v)} data-lw-then={v} />
                    <span>{t(`lw.drop.then.${v}`, { n: files.length })}</span>
                  </label>
                );
              })}
              {projectId && !ai.data?.enabled && <p className="text-xs text-zinc-500">{t('lw.drop.noAi')}</p>}
            </fieldset>
          </>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" busy={busy} disabled={!projectId} onClick={() => void go()} data-lw-drop-go="">
            {t('lw.drop.go')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
