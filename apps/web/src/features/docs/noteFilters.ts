import type { PageDto } from '@werft/contracts';
import { locale } from '../../i18n/index.js';

export type NoteFilters = { search: string; tag: string; from: string; until: string; order: 'tree' | 'newest' | 'oldest' };
export const emptyNoteFilters: NoteFilters = { search: '', tag: '', from: '', until: '', order: 'tree' };
export const noteFiltersActive = (f: NoteFilters) => !!(f.search.trim() || f.tag || f.from || f.until || f.order !== 'tree');
export function filterNotes(pages: PageDto[], f: NoteFilters, matchArea: (id: string | null) => boolean): PageDto[] {
  const needle = f.search.trim().toLocaleLowerCase(locale);
  const result = pages.filter(p => matchArea(p.areaId)
    && (!needle || [p.title, ...(p.tags ?? [])].some(value => value.toLocaleLowerCase(locale).includes(needle)))
    && (!f.tag || (p.tags ?? []).some(tag => tag.toLocaleLowerCase(locale) === f.tag.toLocaleLowerCase(locale)))
    && (!f.from || !!p.noteDate && p.noteDate >= f.from)
    && (!f.until || !!p.noteDate && p.noteDate <= f.until));
  if (f.order !== 'tree') result.sort((a, b) => {
    if (!a.noteDate && b.noteDate) return 1;
    if (a.noteDate && !b.noteDate) return -1;
    const date = (a.noteDate ?? '').localeCompare(b.noteDate ?? '');
    return (f.order === 'newest' ? -date : date) || a.title.localeCompare(b.title, locale) || a.id.localeCompare(b.id);
  });
  return result;
}
