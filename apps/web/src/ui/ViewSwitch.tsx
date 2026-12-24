import '../i18n/deLazy.js';
import { useState } from 'react';
import { LayoutGrid, List } from 'lucide-react';
import { t } from '../i18n/index.js';
import { useMe } from '../platform/queries.js';
import { storage } from '../platform/storage.js';

/**
 * ADR 0250: gemeinsamer Umschalter Zeilen/Karten für Werkzeuge mit Sammlungen (Personen, Termine, Notizen, Gespräche,
 * Mitglieder). Gemerkt wird je Person und Werkzeug auf diesem Gerät – nicht je Projekt, damit die Wahl überall gilt.
 * Die Ablage behält ihren eigenen Umschalter (Teil gespeicherter Ansichten), sieht aber gleich aus.
 */
export type ViewMode = 'liste' | 'karten';

export function useViewMode(tool: string, fallback: ViewMode = 'liste'): [ViewMode, (m: ViewMode) => void] {
  const me = useMe().data?.user.id ?? 'anon';
  const k = `werft.view.${me}.${tool}`;
  const [local, setLocal] = useState<{ k: string; m: ViewMode } | null>(null);
  const stored = storage.get<string>(k);
  const mode: ViewMode = local?.k === k ? local.m : stored === 'karten' || stored === 'liste' ? stored : fallback;
  return [
    mode,
    (m) => {
      storage.set(k, m);
      setLocal({ k, m });
    },
  ];
}

export function CardSwitch({ mode, onChange, cardsLabel }: { mode: ViewMode; onChange: (m: ViewMode) => void; cardsLabel?: string }) {
  const item = (m: ViewMode, label: string, Icon: typeof List) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === m}
      aria-label={label}
      title={label}
      onClick={() => onChange(m)}
      className={`grid size-11 place-items-center rounded-lg transition-colors ${mode === m ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-zinc-100' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'}`}
      data-view={m}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
  return (
    <div role="radiogroup" aria-label={t('layout.label')} className="inline-flex shrink-0 gap-0.5 rounded-xl bg-zinc-100 p-0.5 dark:bg-zinc-800" data-view-switch="">
      {item('liste', t('layout.list'), List)}
      {item('karten', cardsLabel ?? t('layout.cards'), LayoutGrid)}
    </div>
  );
}

/** Farbige Initialen als Ersatz für ein Profilbild – Farbe stabil aus dem Namen. */
export function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
}

/** gleiche Formel wie die Mitglieder-Avatare (ADR 0248): dieselbe Person, überall dieselbe Farbe */
export function hueOf(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

export function Avatar({ name, src, size = 'md', className = '' }: { name: string; src?: string | null; size?: 'sm' | 'md' | 'lg' | 'xl'; className?: string }) {
  const dim = { sm: 'size-6 text-[10px]', md: 'size-8 text-xs', lg: 'size-11 text-sm', xl: 'size-20 text-2xl' }[size];
  if (src) return <img src={src} alt="" loading="lazy" className={`${dim} shrink-0 rounded-full object-cover ${className}`} />;
  const h = hueOf(name);
  return (
    <span aria-hidden className={`${dim} grid shrink-0 place-items-center rounded-full font-semibold ${className}`} style={{ background: `hsl(${h} 65% 90%)`, color: `hsl(${h} 50% 30%)` }} data-initials="" data-glyph={initialsOf(name)} />
  );
}

/** Überlappender Stapel kleiner Avatare mit „+n“. */
export function AvatarStack({ people, max = 4 }: { people: { id: string; name: string; src?: string | null }[]; max?: number }) {
  if (!people.length) return null;
  const shown = people.slice(0, max);
  return (
    <span className="flex items-center" title={people.map((p) => p.name).join(', ')} data-avatar-stack="">
      {shown.map((p, i) => (
        <Avatar key={p.id} name={p.name} src={p.src} size="sm" className={`ring-2 ring-white dark:ring-zinc-950 ${i ? '-ml-2' : ''}`} />
      ))}
      {people.length > max && <span className="-ml-2 grid size-6 place-items-center rounded-full bg-zinc-200 text-[10px] font-medium ring-2 ring-white dark:bg-zinc-700 dark:ring-zinc-950">+{people.length - max}</span>}
    </span>
  );
}
