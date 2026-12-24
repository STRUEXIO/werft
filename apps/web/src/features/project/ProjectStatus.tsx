import { lazy, Suspense, useState, type CSSProperties } from 'react';
import { CircleCheckBig, OctagonAlert, Pencil, Plus, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ProjectHealth } from '@werft/domain';
import type { ProjectSnapshotDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

const Editor = lazy(() => import('./ProjectStatusEditor.js'));

/** Kleine Schilder (Bearbeiten, Lobby-Karten) */
export const HEALTH_STYLE: Record<ProjectHealth, string> = {
  on_track: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  at_risk: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300',
  critical: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
};

/** 0.322.1: große Statuskarte – zurückhaltend getönte Fläche, Symbol mit leichtem Leuchten in der Statusfarbe */
const TONE: Record<ProjectHealth, { icon: LucideIcon; card: string; badge: string; glow: string; shadow: string }> = {
  on_track: {
    icon: CircleCheckBig,
    card: 'border-emerald-200/80 bg-gradient-to-br from-emerald-50 via-white to-white text-emerald-950 dark:border-emerald-900/70 dark:from-emerald-950/60 dark:via-zinc-900 dark:to-zinc-900 dark:text-emerald-50',
    badge: 'bg-gradient-to-br from-emerald-400 to-emerald-600',
    glow: 'bg-emerald-400/25 dark:bg-emerald-500/20',
    shadow: '0 0 0 6px rgb(16 185 129 / 0.12), 0 10px 28px -6px rgb(16 185 129 / 0.6)',
  },
  at_risk: {
    icon: TriangleAlert,
    card: 'border-amber-200/80 bg-gradient-to-br from-amber-50 via-white to-white text-amber-950 dark:border-amber-900/70 dark:from-amber-950/50 dark:via-zinc-900 dark:to-zinc-900 dark:text-amber-50',
    badge: 'bg-gradient-to-br from-amber-400 to-orange-500',
    glow: 'bg-amber-400/30 dark:bg-amber-500/20',
    shadow: '0 0 0 6px rgb(245 158 11 / 0.14), 0 10px 28px -6px rgb(249 115 22 / 0.6)',
  },
  critical: {
    icon: OctagonAlert,
    card: 'border-red-200/80 bg-gradient-to-br from-red-50 via-white to-white text-red-950 dark:border-red-900/70 dark:from-red-950/50 dark:via-zinc-900 dark:to-zinc-900 dark:text-red-50',
    badge: 'bg-gradient-to-br from-red-500 to-red-700',
    glow: 'bg-red-400/25 dark:bg-red-500/20',
    shadow: '0 0 0 6px rgb(239 68 68 / 0.12), 0 10px 28px -6px rgb(220 38 38 / 0.6)',
  },
};

/** Ab hier wird die Notiz gekürzt angezeigt („Mehr anzeigen“) */
export const longNote = (note: string) => note.length > 480 || note.split('\n').length > 8;
export const focusStyle = (x = 50, y = 50): CSSProperties => ({ objectPosition: `${x}% ${y}%` });

export function StatusBadge({ kind, size = 'lg' }: { kind: ProjectHealth; size?: 'lg' | 'sm' }) {
  const tone = TONE[kind];
  const Icon = tone.icon;
  return (
    <span className={`relative grid shrink-0 place-items-center text-white ${tone.badge} ${size === 'lg' ? 'size-14 rounded-2xl' : 'size-9 rounded-xl'}`} style={{ boxShadow: tone.shadow }} aria-hidden>
      <Icon className={size === 'lg' ? 'size-7' : 'size-5'} strokeWidth={2.2} />
    </span>
  );
}

/**
 * ADR 0322: Projektstand über die volle Breite – links eine große Statuskarte (Farbe und Symbol je Status), in der
 * Mitte die Notiz mit Absätzen (lange gekürzt mit „Mehr anzeigen“), rechts optional ein Bild als Blickfang. Ohne Bild
 * zweigeteilt; mittlere Breite: Bild unter der Karte; Handy: Karte, Bild, Text untereinander. Ändern: Projektleitung.
 */
export function ProjectStatus({ snapshot, meId, projectWide }: { snapshot: ProjectSnapshotDto; meId: string; projectWide?: boolean }) {
  const { project, members } = snapshot;
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const lead = project.role === 'lead';
  const h = project.health;
  if (!h && !lead) return null;
  if (editing) {
    return (
      <Suspense fallback={<p className="text-sm text-zinc-500">{t('common.loading')}</p>}>
        <Editor project={project} meId={meId} onClose={() => setEditing(false)} />
      </Suspense>
    );
  }
  if (!h) {
    return (
      <Button variant="ghost" className="justify-self-start px-2 text-sm" onClick={() => setEditing(true)} data-health-set="">
        <Plus className="size-4" aria-hidden /> {t('health.set')}
      </Button>
    );
  }
  const tone = TONE[h.kind];
  const by = h.by ? (members.find((m) => m.userId === h.by)?.name ?? '?') : '?';
  const long = !!h.note && longNote(h.note);
  const img = h.imageUrl;
  const cols = img
    ? h.note
      ? '@2xl:grid-cols-[minmax(13rem,16rem)_minmax(0,1fr)] @4xl:grid-cols-[minmax(14rem,17rem)_minmax(0,1fr)_minmax(16rem,26rem)]'
      : '@2xl:grid-cols-[minmax(13rem,16rem)_minmax(0,28rem)]'
    : '@2xl:grid-cols-[minmax(13rem,16rem)_minmax(0,1fr)]';
  return (
    <div className="@container">
    <section aria-label={t('health.title')} data-health={h.kind} className={`grid grid-cols-1 items-stretch gap-4 ${cols}`}>
      <div className={`relative isolate flex flex-col overflow-hidden rounded-2xl border p-4 sm:p-6 ${tone.card}`} data-health-card="">
        <div aria-hidden className={`pointer-events-none absolute -top-14 -right-14 -z-10 size-40 rounded-full blur-3xl ${tone.glow}`} />
        <StatusBadge kind={h.kind} />
        <p className="mt-4 text-xs font-medium tracking-wide uppercase opacity-60">{t('health.title')}</p>
        <p className="text-2xl leading-tight font-semibold">{t(`health.${h.kind}` as MessageKey)}</p>
        {projectWide && <span className="mt-2 self-start rounded-full border border-current/20 px-2 py-0.5 text-xs opacity-70">{t('overview.projectWide')}</span>}
        <div className="mt-auto flex flex-wrap items-center gap-x-2 pt-4">
          <span className="text-xs opacity-60">{t('health.by', { name: by, when: formatWhen(h.at) })}</span>
          {lead && (
            <button type="button" onClick={() => setEditing(true)} className="-mr-2 ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium opacity-80 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10" data-health-change="">
              <Pencil className="size-3.5" aria-hidden /> {t('health.change')}
            </button>
          )}
        </div>
      </div>
      {img && (
        <div className={`relative order-2 aspect-[16/9] overflow-hidden rounded-2xl bg-zinc-100 @2xl:aspect-auto @2xl:min-h-44 dark:bg-zinc-800 ${h.note ? '@2xl:col-start-1 @2xl:row-start-2 @4xl:col-start-3 @4xl:row-start-1' : ''}`} data-health-image="">
          <img src={img} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" style={focusStyle(h.imageFocusX, h.imageFocus)} />
        </div>
      )}
      {h.note && (
        <div className={`order-3 min-w-0 self-start pt-1 ${img ? '@2xl:col-start-2 @2xl:row-span-2 @2xl:row-start-1 @4xl:row-span-1' : ''}`}>
          <div className={`whitespace-pre-line text-[15px] leading-relaxed text-zinc-800 dark:text-zinc-200 ${long && !open ? 'line-clamp-7' : ''}`} data-health-note="">
            {h.note}
          </div>
          {long && (
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="-ml-2 mt-1 min-h-10 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-health-more="">
              {t(open ? 'health.less' : 'health.more')}
            </button>
          )}
        </div>
      )}
    </section>
    </div>
  );
}

/** ADR 0334: Rahmen, Leuchten und Symbol in derselben Statusfarbe (rgb ohne Alpha) */
const RING: Record<ProjectHealth, { border: string; rgb: string }> = {
  on_track: { border: 'border-emerald-400', rgb: '16 185 129' },
  at_risk: { border: 'border-amber-400', rgb: '245 158 11' },
  critical: { border: 'border-red-500', rgb: '239 68 68' },
};

/**
 * ADR 0334: Projektstand als Widget der Übersicht – wie die anderen Widgets auf dunklem Bild (Widget-Bild, sonst das
 * Bild des Status), aber auffälliger: Rahmen in der Statusfarbe, Symbol mit Leuchten in dieselbe Farbe Richtung Rand,
 * daneben (breit) oder darunter (schmal) die Notiz.
 */
export function StatusWidget({ snapshot, meId, projectWide, title, image, className = '' }: { snapshot: ProjectSnapshotDto; meId: string; projectWide?: boolean; title: string; image?: string | null; className?: string }) {
  const { project, members } = snapshot;
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const lead = project.role === 'lead';
  const h = project.health;
  if (!h && !lead) return null;
  if (editing)
    return (
      <section aria-label={title} className={`min-w-0 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 ${className}`} data-lobby-widget="status">
        <Suspense fallback={<p className="text-sm text-zinc-500">{t('common.loading')}</p>}>
          <Editor project={project} meId={meId} onClose={() => setEditing(false)} />
        </Suspense>
      </section>
    );
  if (!h)
    return (
      <section aria-label={title} className={`grid min-w-0 place-items-center rounded-2xl border border-dashed border-zinc-300 p-6 dark:border-zinc-700 ${className}`} data-lobby-widget="status">
        <Button variant="ghost" className="px-2 text-sm" onClick={() => setEditing(true)} data-health-set="">
          <Plus className="size-4" aria-hidden /> {t('health.set')}
        </Button>
      </section>
    );
  const ring = RING[h.kind];
  const by = h.by ? (members.find((m) => m.userId === h.by)?.name ?? '?') : '?';
  const long = !!h.note && longNote(h.note);
  // 0.337.2: das Bild des Status geht vor – das Widget-Bild ist nur der Rückfall ohne Statusbild
  const own = !!h.imageUrl;
  const img = h.imageUrl || image;
  return (
    <section aria-label={title} data-health={h.kind} data-lobby-widget="status" data-lobby-widget-style="cover" className={`@container relative isolate min-w-0 overflow-hidden rounded-2xl border-2 bg-zinc-800 text-white shadow-sm ${ring.border} ${className}`} style={{ '--color-accent-text': '#ffffff' } as CSSProperties}>
      {img && <img src={img} alt="" loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 -z-30 size-full object-cover" style={own ? focusStyle(h.imageFocusX, h.imageFocus) : undefined} data-health-image="" />}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-20 bg-gradient-to-br from-black/80 via-black/65 to-black/45" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10" style={{ background: `radial-gradient(circle at 3.25rem 4.75rem, rgb(${ring.rgb} / 0.55), rgb(${ring.rgb} / 0.18) 9rem, transparent 16rem)` }} data-health-glow="" />
      <h2 className="flex items-center gap-2 px-4 pt-4 text-sm font-semibold text-white/80">
        <span className="truncate">{title}</span>
        {projectWide && <span className="rounded-full border border-white/30 px-2 py-0.5 text-xs font-normal text-white/75">{t('overview.projectWide')}</span>}
      </h2>
      <div className={`grid gap-4 p-4 ${h.note ? '@xl:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]' : ''}`} data-health-card="">
        <div className="flex flex-col">
          <StatusBadge kind={h.kind} />
          <p className="mt-3 text-2xl leading-tight font-semibold">{t(`health.${h.kind}` as MessageKey)}</p>
          <div className="mt-auto flex flex-wrap items-center gap-x-2 pt-3">
            <span className="text-xs text-white/65">{t('health.by', { name: by, when: formatWhen(h.at) })}</span>
            {lead && (
              <button type="button" onClick={() => setEditing(true)} className="-mr-2 ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-white/85 hover:bg-white/10 hover:text-white" data-health-change="">
                <Pencil className="size-3.5" aria-hidden /> {t('health.change')}
              </button>
            )}
          </div>
        </div>
        {h.note && (
          <div className="min-w-0 self-start">
            <div className={`whitespace-pre-line text-[15px] leading-relaxed text-white/90 ${long && !open ? 'line-clamp-7' : ''}`} data-health-note="">
              {h.note}
            </div>
            {long && (
              <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="-ml-2 mt-1 min-h-10 rounded-lg px-2 text-sm font-medium text-white hover:bg-white/10" data-health-more="">
                {t(open ? 'health.less' : 'health.more')}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
