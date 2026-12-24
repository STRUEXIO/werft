import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { FileFilters } from './FileOrder.js';
import { entryFilters, rememberedFilters, rememberFilters, urlFilters } from './filePreferences.js';

/** Adresse bleibt die Quelle während der Bedienung; der Speicher ergänzt nur den ersten Einstieg. */
export function useFileFilters(projectId: string, viewer: string, mode: string): FileFilters {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const fromUrl = useMemo(() => urlFilters(raw), [raw]);
  const [entry, setEntry] = useState<{ raw: typeof raw; filters: FileFilters } | null>(() => ({
    raw, filters: entryFilters(raw, rememberedFilters(projectId, viewer), mode),
  }));
  // Nur beim Einstieg wiederherstellen. Später ist auch eine leere Adresse gültig (Zurücksetzen/gespeicherte Ansicht).
  if (entry && entry.raw !== raw) setEntry(null);
  const filters = entry?.raw === raw ? entry.filters : fromUrl;
  useEffect(() => {
    if (!entry || !Object.keys(entry.filters).length || Object.keys(urlFilters(entry.raw)).length) return;
    void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...entry.raw, ...entry.filters }, replace: true });
  }, [entry, navigate, projectId]);
  useEffect(() => {
    if (mode === 'ablage') rememberFilters(projectId, viewer, filters);
  }, [projectId, viewer, mode, filters]);
  return filters;
}
