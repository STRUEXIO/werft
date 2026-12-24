import { useSyncExternalStore } from 'react';
import type { JournalKind, LinkKind } from '@werft/contracts';
export type JournalSource = { projectId: string; kind: LinkKind; id: string; title: string; areaId: string | null; body?: string; draftId?: string; entryKind?: JournalKind };
let current: JournalSource | null = null;
const listeners = new Set<() => void>();
export function captureJournal(source: JournalSource | null) { current = source; for (const fn of listeners) fn(); }
export function useJournalCapture() { return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => current); }
