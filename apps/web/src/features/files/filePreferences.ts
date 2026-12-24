import { fileViewStateSchema } from '@werft/contracts';
import { storage } from '../../platform/storage.js';
import type { FileFilters, SortState } from './FileOrder.js';

export const FILTER_KEYS = ['suche', 'umfang', 'typ', 'datum', 'von', 'bis', 'person', 'offen', 'abnahme', 'neu', 'tag', 'tagmodus', 'layout'] as const;
const filterSchema = fileViewStateSchema.omit({ sort: true, dir: true, ordner: true });
const sortSchema = fileViewStateSchema.pick({ sort: true, dir: true });
const key = (kind: string, projectId: string, viewer: string) => `werft.files.${kind}.${viewer}.${projectId}`;
export const DEFAULT_SORT: SortState = { key: 'name', dir: 'asc' };

export function rememberedFilters(projectId: string, viewer: string): FileFilters {
  const parsed = filterSchema.safeParse(storage.get(key('filters', projectId, viewer)) ?? {});
  if (!parsed.success) return {};
  const { layout, ...filters } = parsed.data;
  // Addresses do not use a parameter for the standard list.
  return { ...filters, ...(layout === 'raster' ? { layout } : {}) };
}

export function rememberFilters(projectId: string, viewer: string, filters: FileFilters) {
  storage.set(key('filters', projectId, viewer), filters);
}

export function urlFilters(raw: Record<string, unknown>): FileFilters {
  return Object.fromEntries(FILTER_KEYS.filter(k => typeof raw[k] === 'string' && raw[k]).map(k => [k, raw[k]])) as FileFilters;
}

/** A link with its own settings is a complete view, not an addition to old filters. */
export function entryFilters(raw: Record<string, unknown>, saved: FileFilters, mode: string): FileFilters {
  const fromUrl = urlFilters(raw);
  return mode !== 'ablage' || raw.datei || raw.ordner || Object.keys(fromUrl).length ? fromUrl : saved;
}

export function rememberedSort(projectId: string, viewer: string): SortState {
  const saved = storage.get(key('sort', projectId, viewer));
  // Take over the previous sorting once; in future separately per account/guest view.
  const legacyKey = `werft.files.sort.${projectId}`;
  const old = saved === undefined ? storage.get<SortState>(legacyKey) : undefined;
  const parsed = sortSchema.safeParse(saved ?? (old ? { sort: old.key, dir: old.dir } : {}));
  const result = parsed.success && parsed.data.sort && parsed.data.dir ? { key: parsed.data.sort, dir: parsed.data.dir } : DEFAULT_SORT;
  if (old) {
    rememberSort(projectId, viewer, result);
    storage.remove(legacyKey);
  }
  return result;
}

export function rememberSort(projectId: string, viewer: string, sort: SortState) {
  // Also save the standard: no later revival of an old sorting.
  storage.set(key('sort', projectId, viewer), { sort: sort.key, dir: sort.dir });
}
