import '../../i18n/deLazy.js';
import { useId, useState } from 'react';
import { CalendarDays, Pencil, Plus, X } from 'lucide-react';
import type { EventListDto, PageDto } from '@werft/contracts';
import { useQuery } from '@tanstack/react-query';
import { t, locale } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { updateNoteMetadata } from './docActions.js';

export const noteDayLabel = (date: string) => date.split('-').reverse().join('.');
export function noteTags(pages: PageDto[]): string[] {
  return [...new Map(pages.flatMap(p => p.tags ?? []).map(tag => [tag.toLocaleLowerCase(locale), tag])).values()].sort((a, b) => a.localeCompare(b, locale));
}

export function NoteMetadata({ page, pages, editable }: { page: PageDto; pages: PageDto[]; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const has = !!page.noteDate || !!page.tags?.length;
  if (!has && !editable) return null;
  return <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400" data-note-meta="">
    {page.noteDate && <span className="inline-flex items-center gap-1"><CalendarDays className="size-3.5" aria-hidden /><time dateTime={page.noteDate}>{noteDayLabel(page.noteDate)}</time></span>}
    {(page.tags ?? []).map(tag => <span key={tag} className="max-w-full rounded-full bg-zinc-100 px-2 py-1 break-words dark:bg-zinc-800" data-note-tag={tag}>{tag}</span>)}
    {editable && <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={has ? t('noteMeta.edit') : undefined} data-note-meta-edit="">
      {has ? <Pencil className="size-3.5" aria-hidden /> : <><Plus className="size-3.5" aria-hidden />{t('noteMeta.add')}</>}
    </button>}
    {open && <MetadataSheet page={page} suggestions={noteTags(pages)} onClose={() => setOpen(false)} />}
  </div>;
}

function MetadataSheet({ page, suggestions, onClose }: { page: PageDto; suggestions: string[]; onClose: () => void }) {
  // Eine Live-Aktualisierung darf die Version eines bereits geöffneten Entwurfs nicht still anheben.
  const [base, setBase] = useState(page);
  const [date, setDate] = useState(page.noteDate ?? '');
  const [tags, setTags] = useState(page.tags ?? []);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listId = useId();
  const combined = () => {
    const result = [...tags];
    for (const part of draft.split(',')) {
      const value = part.trim();
      if (!value) continue;
      const canonical = suggestions.find(x => x.toLocaleLowerCase(locale) === value.toLocaleLowerCase(locale)) ?? value;
      if (!result.some(x => x.toLocaleLowerCase(locale) === canonical.toLocaleLowerCase(locale))) result.push(canonical);
    }
    if (result.length > 12 || result.some(x => x.length > 50)) { setError(t('noteMeta.tagsInvalid')); return null; }
    return result;
  };
  const add = () => { const result = combined(); if (result) { setTags(result); setDraft(''); setError(''); } };
  return <Sheet open onClose={onClose} title={t('noteMeta.edit')}>
    <form className="space-y-4 text-sm" data-note-meta-form="" onSubmit={async e => {
      e.preventDefault(); if (busy) return; const result = combined(); if (!result) return;
      const patch: { noteDate?: string | null; tags?: string[] } = {};
      if ((base.noteDate ?? '') !== date) patch.noteDate = date || null;
      if (JSON.stringify(base.tags ?? []) !== JSON.stringify(result)) patch.tags = result;
      if (!Object.keys(patch).length) return onClose();
      setBusy(true); setError('');
      try { await updateNoteMetadata(base, patch); onClose(); }
      catch (err) {
        if (err instanceof ApiError && err.code === 'version_conflict' && err.body.current) {
          const current = err.body.current as PageDto;
          // Nur selbst bearbeitete Felder als Entwurf behalten; unberührte Angaben frisch übernehmen.
          if (!('noteDate' in patch)) setDate(current.noteDate ?? '');
          if (!('tags' in patch)) { setTags(current.tags ?? []); setDraft(''); }
          setBase(current);
          setError(t('noteMeta.conflict'));
        } else setError(err instanceof Error ? err.message : t('error.generic'));
      }
      finally { setBusy(false); }
    }}>
      <fieldset disabled={busy} className="space-y-4">
      <label className="block space-y-1"><span>{t('noteMeta.date')}</span><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      <p className="text-xs text-zinc-500">{t('noteMeta.dateHint')}</p>
      <div className="space-y-2">
        <label className="block space-y-1"><span>{t('noteMeta.tags')}</span><Input value={draft} onChange={e => setDraft(e.target.value)} list={listId} placeholder={t('noteMeta.tagPlaceholder')} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} /></label>
        <datalist id={listId}>{suggestions.filter(x => !tags.includes(x)).map(x => <option key={x} value={x} />)}</datalist>
        <Button type="button" variant="ghost" onClick={add} disabled={!draft.trim()}>{t('noteMeta.tagAdd')}</Button>
        <div className="flex flex-wrap gap-1">{tags.map(tag => <button type="button" key={tag} aria-label={t('noteMeta.tagRemove', { tag })} onClick={() => setTags(tags.filter(x => x !== tag))} className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full bg-zinc-100 px-3 break-words dark:bg-zinc-800">{tag}<X className="size-3.5 shrink-0" aria-hidden /></button>)}</div>
        <p className="text-xs text-zinc-500">{t('noteMeta.tagsHint')}</p>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <Button type="submit" variant="primary" busy={busy}>{t('common.save')}</Button>
      </fieldset>
    </form>
  </Sheet>;
}

export function NoteTemplateSheet({ projectId, withEvents, onClose, onCreate }: { projectId: string; withEvents: boolean; onClose: () => void; onCreate: (title: string, template: 'meeting' | 'decision', noteDate: string | null, event: { id: string; areaId: string | null } | null) => void }) {
  const templateLabel = useId();
  const [template, setTemplate] = useState<'meeting' | 'decision'>('meeting');
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [eventId, setEventId] = useState('');
  // ADR 0226: Besprechung zu einem Termin – kommende und Termine der letzten 30 Tage, nächste zuerst
  const events = useQuery({ queryKey: ['p', projectId, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${projectId}/events`), enabled: withEvents && template === 'meeting' });
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const choices = (events.data?.items ?? []).filter(e => e.state !== 'cancelled' && e.startDay && e.endDay! >= since).sort((a, b) => a.startDay!.localeCompare(b.startDay!));
  const picked = template === 'meeting' ? choices.find(e => e.id === eventId) ?? null : null;
  const pick = (id: string) => {
    const e = choices.find(x => x.id === id);
    const before = choices.find(x => x.id === eventId);
    setEventId(id);
    // Titel und Datum vorbelegen, solange sie nicht selbst geändert wurden
    if (e && (!title.trim() || title === before?.title)) setTitle(e.title);
    if (e && (!date || date === before?.startDay)) setDate(e.startDay ?? '');
  };
  return <Sheet open onClose={onClose} title={t('noteTemplate.title')}>
    <form className="space-y-4 text-sm" data-note-template-form="" onSubmit={e => { e.preventDefault(); onCreate(title.trim() || t(`noteTemplate.${template}`), template, date || null, picked ? { id: picked.id, areaId: picked.areaId } : null); }}>
      <div className="space-y-1"><label id={templateLabel} className="block">{t('noteTemplate.choose')}</label><select aria-labelledby={templateLabel} value={template} onChange={e => setTemplate(e.target.value as typeof template)} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-transparent px-3 dark:border-zinc-700"><option value="meeting">{t('noteTemplate.meeting')}</option><option value="decision">{t('noteTemplate.decision')}</option></select></div>
      <p className="text-xs text-zinc-500">{t(`noteTemplate.${template}Hint`)}</p>
      {template === 'meeting' && choices.length > 0 && <label className="block space-y-1"><span>{t('protocol.event')}</span>
        <select value={eventId} onChange={e => pick(e.target.value)} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-transparent px-3 dark:border-zinc-700" data-note-template-event="">
          <option value="">{t('protocol.noEvent')}</option>
          {choices.map(e => <option key={e.id} value={e.id}>{`${e.startDay!.split('-').reverse().join('.')} · ${e.title}`}</option>)}
        </select>
        <span className="block text-xs text-zinc-500">{t('protocol.eventHint')}</span>
      </label>}
      <label className="block space-y-1"><span>{t('noteTemplate.name')}</span><Input value={title} maxLength={200} onChange={e => setTitle(e.target.value)} placeholder={t(`noteTemplate.${template}`)} /></label>
      <label className="block space-y-1"><span>{t('noteMeta.date')}</span><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      <Button type="submit" variant="primary">{t('noteTemplate.create')}</Button>
    </form>
  </Sheet>;
}
