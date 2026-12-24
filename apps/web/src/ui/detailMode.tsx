import { Maximize2, Minimize2 } from 'lucide-react';
import type { DetailKind, DetailMode, DisplayPrefs } from '@werft/contracts';
import { t } from '../i18n/index.js';
import { currentDisplay, DETAIL_KIND_LIST, saveDisplay, useDisplayPrefs } from '../platform/display.js';
import { queryClient, keys, useMe } from '../platform/queries.js';
import { storage } from '../platform/storage.js';
import { toast } from '../platform/toast.js';
import { useMedia } from './useMedia.js';

/**
 * ADR 0359/0360: Detailansichten als Seitenleiste oder Vollbild. Eine Wahl für alle (`all`), Abweichungen je Art, im
 * Konto gespeichert (alle Geräte). Wer nichts gewählt hat, bekommt die Vorgabe der Instanz. Vollbild gibt es ab 1024 px
 * Breite; darunter sind Seitenleisten ohnehin bildschirmfüllend.
 */
export const FULL_QUERY = '(min-width: 1024px)';

type Details = NonNullable<DisplayPrefs['details']>;

/** Wirksame Wahl einer Art: eigene Abweichung → eigene Wahl für alle → Vorgabe der Instanz → Seitenleiste */
export function detailModeOf(details: Details | undefined, kind: DetailKind, instance: 'full' | undefined): DetailMode {
  return details?.[kind] ?? details?.all ?? instance ?? 'sheet';
}

function instanceDefault(): 'full' | undefined {
  return (queryClient.getQueryData(keys.me) as { detailDefault?: 'full' } | null | undefined)?.detailDefault;
}

export function useDetailFull(kind: DetailKind): boolean {
  const prefs = useDisplayPrefs();
  const me = useMe();
  const wide = useMedia(FULL_QUERY);
  return wide && detailModeOf(prefs.details, kind, me.data?.detailDefault) === 'full';
}

function save(details: Details) {
  const next: DisplayPrefs = { ...currentDisplay(), details };
  if (!Object.keys(details).length) delete next.details;
  saveDisplay(next, true).catch(() => toast(t('look.savedLocal'), { kind: 'error' }));
}

/** Setzt die Wahl einer Art; deckt sie sich mit der Wahl für alle, entfällt die Abweichung */
export function setDetailMode(kind: DetailKind, full: boolean) {
  const details: Details = { ...(currentDisplay().details ?? {}) };
  const mode: DetailMode = full ? 'full' : 'sheet';
  const base = details.all ?? instanceDefault() ?? 'sheet';
  if (mode === base) delete details[kind];
  else details[kind] = mode;
  save(details);
}

/** Eine Wahl für alle Arten – Abweichungen entfallen */
export function setAllDetailModes(full: boolean) {
  save({ all: full ? 'full' : 'sheet' });
}

const ASKED = 'werft.detailMode.asked';

/** Knopf im Kopf einer Detailansicht: Vollbild ↔ Seitenleiste für diese Art; beim ersten Mal das Angebot „für alle“ */
export function DetailModeToggle({ kind }: { kind: DetailKind }) {
  const wide = useMedia(FULL_QUERY);
  const full = useDetailFull(kind);
  if (!wide) return null;
  const label = t(full ? 'detailMode.toSheet' : 'detailMode.toFull');
  const Icon = full ? Minimize2 : Maximize2;
  function toggle() {
    setDetailMode(kind, !full);
    if (storage.get(ASKED)) return;
    storage.set(ASKED, true);
    const others = DETAIL_KIND_LIST.filter((k) => k !== kind);
    if (!others.length) return;
    toast(t(full ? 'detailMode.askAllSheet' : 'detailMode.askAllFull'), { action: { label: t('detailMode.applyAll'), run: () => setAllDetailModes(!full) }, ms: 10000 });
  }
  return (
    <button type="button" onClick={toggle} title={label} aria-label={label} aria-pressed={full} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800" data-detail-mode={kind}>
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
