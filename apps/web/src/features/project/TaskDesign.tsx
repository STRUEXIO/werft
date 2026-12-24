import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { FileDrop } from '../../ui/FileDrop.js';
import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { normalizeColor, type ColorValue } from '@werft/domain';
import type { FileDto, TaskDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { setOp } from '../../platform/saveStatus.js';
import { upsertTask } from '../../platform/realtime.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';
import { AccentBar, makeThumb, TaskCover } from './Cover.js';
import { labelSwatches } from './Labels.js';
import { ColorPicker } from '../../ui/ColorPicker.js';
import { updateTask } from './taskActions.js';
import { TaskImagePicker } from './TaskImagePicker.js';

type Source = { kind: 'keep' } | { kind: 'none' } | { kind: 'file'; file: FileDto } | { kind: 'upload'; file: File; url: string };

/**
 * Projektinsel W03: Gestaltung einer Aufgabe – Akzentfarbe aus einer kleinen, kontrastgeprüften Palette und ein
 * optionales Titelbild (aus den Projektbildern oder neu hochgeladen) mit Ausschnitt und Alternativtext. Alles zuerst
 * als Vorschau; „Übernehmen“ speichert, „Verwerfen“ stellt den vorigen Stand wieder her. Entfernen des Titelbilds
 * löscht nie die Bilddatei.
 */
export function TaskDesign({ task, canEdit, bare }: { task: TaskDto; canEdit: boolean; /** im eigenen Abschnitt (ADR 0175): ohne Linie und zweite Überschrift */ bare?: boolean }) {
  const [accent, setAccent] = useState<ColorValue | null>(task.accent);
  const [source, setSource] = useState<Source>({ kind: 'keep' });
  const [y, setY] = useState(task.cover?.y ?? 50);
  const [alt, setAlt] = useState(task.cover?.alt ?? '');
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    return () => { if (source.kind === 'upload') URL.revokeObjectURL(source.url); };
  }, [source]);

  const hasCover = source.kind === 'file' || source.kind === 'upload' || (source.kind === 'keep' && !!task.cover);
  const coverChanged = source.kind !== 'keep' || (!!task.cover && (y !== task.cover.y || alt.trim() !== task.cover.alt));
  const dirty = accent !== task.accent || coverChanged;
  const previewUrl = source.kind === 'file' ? imagePreviewUrl(`/api/files/${source.file.id}/download?v=${source.file.version}`, 1280) : source.kind === 'upload' ? source.url : null;

  const reset = () => {
    setAccent(task.accent);
    setSource({ kind: 'keep' });
    setY(task.cover?.y ?? 50);
    setAlt(task.cover?.alt ?? '');
    setChoosing(false);
  };

  async function apply() {
    setBusy(true);
    // ADR 0175: Titelbild läuft nicht über den Ausgangskorb – Stand trotzdem im Kopf (erst die Serverantwort bestätigt)
    const key = `task:${task.id}`;
    const label = t('design.cover');
    if (coverChanged) setOp(key, { id: 'cover', label, state: 'saving' }, task.projectId);
    try {
      if (accent !== task.accent) updateTask(task, { accent }, { accent });
      if (source.kind === 'none' && task.cover) {
        upsertTask(task.projectId, await api.del<TaskDto>(`/api/tasks/${task.id}/cover?opId=${newOpId()}`));
      } else if (coverChanged && hasCover) {
        let fileId = task.cover?.fileId ?? '';
        let thumb: { blob: Blob; ratio: number } | null = null;
        if (source.kind === 'file') {
          fileId = source.file.id;
          thumb = await makeThumb(await (await fetch(imagePreviewUrl(`/api/files/${fileId}/download?v=${source.file.version}`, 1280), { credentials: 'same-origin' })).blob());
        } else if (source.kind === 'upload') {
          // Neues Bild liegt danach in den Projektdateien (Quelle); das Titelbild verweist darauf
          const res = await fetch(`/api/projects/${task.projectId}/files?opId=${newOpId()}&same=new`, {
            method: 'POST',
            headers: { 'x-werft-upload': '1', 'content-type': source.file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(source.file.name) },
            body: source.file,
            credentials: 'same-origin',
          });
          const body = (await res.json().catch(() => null)) as { file?: FileDto; message?: string } | null;
          if (!res.ok || !body?.file) throw new Error(body?.message ?? t('design.failed'));
          fileId = body.file.id;
          thumb = await makeThumb(source.file);
        }
        const q = new URLSearchParams({ opId: newOpId(), fileId, y: String(Math.round(y)), ratio: String(thumb?.ratio ?? task.cover?.ratio ?? 1.5), alt: alt.trim() });
        const res = await fetch(`/api/tasks/${task.id}/cover?${q}`, {
          method: 'PUT',
          headers: { 'x-werft-upload': '1', ...(thumb ? { 'content-type': thumb.blob.type || 'image/png' } : {}) },
          body: thumb?.blob,
          credentials: 'same-origin',
        });
        const body = (await res.json().catch(() => null)) as (TaskDto & { message?: string }) | null;
        if (!res.ok || !body?.id) throw new Error(body?.message ?? t('design.failed'));
        upsertTask(task.projectId, body);
      }
      if (coverChanged) setOp(key, { id: 'cover', label, state: 'saved' });
      setSource({ kind: 'keep' });
      setChoosing(false);
    } catch (err) {
      // Entwurf bleibt stehen – erneut versuchen oder verwerfen; der Kopf nennt den Fehler, bis er behoben ist
      if (coverChanged) setOp(key, { id: 'cover', label, state: 'failed', reason: err instanceof Error ? err.message : t('design.failed'), retry: () => void apply() });
      toast(err instanceof Error ? err.message : t('design.failed'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t('design.title')} className={bare ? 'space-y-3' : 'space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800'} data-task-design="">
      {!bare && <h3 className="text-sm font-semibold">{t('design.title')}</h3>}
      {/* Vorschau: so erscheint die Karte – vor dem Speichern */}
      <div className="relative max-w-72 overflow-hidden rounded-xl border border-zinc-200 bg-white p-2 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-950" data-design-preview="" aria-label={t('design.preview')}>
        <AccentBar accent={accent} className="inset-x-0 top-0 h-1" />
        {previewUrl ? (
          <img src={previewUrl} alt="" draggable={false} style={{ objectPosition: `50% ${y}%` }} className="-mx-2 -mt-2 mb-2 block aspect-video max-h-40 w-[calc(100%+1rem)] max-w-none object-cover" />
        ) : (
          hasCover && <TaskCover task={{ id: task.id, cover: task.cover && { ...task.cover, y } }} decorative className="-mx-2 -mt-2 mb-2 aspect-video max-h-40 w-[calc(100%+1rem)] max-w-none" />
        )}
        <p className="font-medium break-words">{task.title}</p>
      </div>
      {canEdit && (
        <>
          {/* ADR 0134: Palette und eigene Farbe; die Karte oben ist die Vorschau, gespeichert wird mit „Übernehmen“ */}
          <div className="space-y-1">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('design.accent')}</p>
            <ColorPicker label={t('design.accent')} value={accent} onChange={(v) => setAccent(v ? normalizeColor(v) : null)} palette={labelSwatches()} none={t('design.noAccent')} data-design-accent="" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setChoosing((v) => !v)} disabled={busy} aria-expanded={choosing}>
              <ImagePlus className="size-4" aria-hidden /> {t('design.fromStore')}
            </Button>
            {hasCover && (
              <Button variant="ghost" disabled={busy} onClick={() => setSource({ kind: 'none' })}>
                <Trash2 className="size-4" aria-hidden /> {t('design.removeCover')}
              </Button>
            )}
          </div>
          {choosing && (
            <div className="space-y-2 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900" data-cover-chooser="">
              <TaskImagePicker projectId={task.projectId} selected={source.kind === 'file' ? source.file.id : source.kind === 'keep' ? task.cover?.fileId : undefined} disabled={busy} onSelect={file => {
                setSource({ kind: 'file', file });
                setAlt(file.name.replace(/\.[^.]+$/, '').slice(0, 200));
              }} />
              <FileDrop label={t('design.upload')} disabled={busy} accept="image/png,image/jpeg,image/webp,image/gif" onFiles={files => {
                const f = files[0]; if (!f) return;
                setSource({ kind: 'upload', file: f, url: URL.createObjectURL(f) });
                setAlt(a => a || f.name.replace(/\.[^.]+$/, ''));
              }} />
              <p className="text-xs text-zinc-500">{t('design.uploadHint')}</p>
            </div>
          )}
          {hasCover && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="block text-sm font-medium">{t('design.focus')}</span>
                <input type="range" min={0} max={100} step={5} value={y} onChange={(e) => setY(Number(e.target.value))} className="w-full accent-[var(--color-accent)]" aria-valuetext={t('design.focusValue', { n: y })} />
              </label>
              <label className="space-y-1">
                <span className="block text-sm font-medium">{t('design.alt')}</span>
                <Input value={alt} maxLength={200} onChange={(e) => setAlt(e.target.value)} placeholder={t('design.altHint')} />
              </label>
            </div>
          )}
          {dirty && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void apply()} busy={busy}>
                {t('design.apply')}
              </Button>
              <Button variant="ghost" onClick={reset} disabled={busy}>
                {t('design.discard')}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
