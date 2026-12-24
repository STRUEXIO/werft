import '../../i18n/deLazy.js';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { PROJECT_HEALTH, type ProjectHealth } from '@werft/domain';
import { HEALTH_NOTE_MAX, type ProjectDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { ProjectPhotoPicker } from '../admin/ProjectPhotoPicker.js';
import { setHealth } from './projectActions.js';
import { Sparkles } from 'lucide-react';
import type { AiHealthDto } from '@werft/contracts';
import { api, ApiError } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { useAiStatus } from '../ai/useAi.js';
import { noteInJournal } from '../ai/aiJournalNote.js';
import { focusStyle, HEALTH_STYLE } from './ProjectStatus.js';

/** 0.322 (ADR 0322): Projektstand bearbeiten – Status, Notiz mit Absätzen, Bild aus der Bibliothek oder eigenes */
export default function ProjectStatusEditor({ project, meId, onClose }: { project: ProjectDto; meId: string; onClose: () => void }) {
  const h = project.health;
  const [kind, setKind] = useState<ProjectHealth>(h?.kind ?? 'on_track');
  const [note, setNote] = useState(h?.note ?? '');
  /** undefined = Bild unverändert lassen */
  const [image, setImage] = useState<string | null | undefined>(undefined);
  const [focus, setFocus] = useState({ x: h?.imageFocusX ?? 50, y: h?.imageFocus ?? 50 });
  const shown = image !== undefined ? image : (h?.imageUrl ?? null);
  // ADR 0329: assessment by the AI – fills the form, the lead decides
  const ai = useAiStatus(project.id, project.role === 'lead');
  const [assessing, setAssessing] = useState(false);
  const [assessed, setAssessed] = useState<AiHealthDto | null>(null);
  async function assess() {
    setAssessing(true);
    try {
      const r = await api.post<AiHealthDto>(`/api/projects/${project.id}/ai/health`, {});
      setAssessed(r);
      setKind(r.kind);
      setNote(r.note);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setAssessing(false);
    }
  }
  const save = () => {
    setHealth(project, { kind, note: note.trim() || null, ...(image !== undefined ? { image } : {}), ...(shown ? { imageFocus: focus.y, imageFocusX: focus.x } : {}) }, meId);
    if (assessed && ai.data?.journal) window.setTimeout(() => void noteInJournal(project.id, assessed.resultId), 800);
    onClose();
  };
  return (
    <section aria-label={t('health.title')} className="space-y-4" data-health-editor="">
      {ai.data?.enabled && (
        <div className="max-w-3xl space-y-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900 dark:bg-violet-950/30" data-health-ai="">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" busy={assessing} onClick={() => void assess()} data-health-ai-run="">
              <Sparkles className="size-4" aria-hidden /> {t(assessed ? 'aiHealth.again' : 'aiHealth.run')}
            </Button>
            <span className="text-xs text-zinc-600 dark:text-zinc-400">{t(assessed ? 'aiHealth.filled' : 'aiHealth.hint')}</span>
          </div>
          {assessed && !!assessed.reasons.length && (
            <ul className="list-disc space-y-1 pl-6 text-sm text-zinc-700 dark:text-zinc-300" data-health-ai-reasons="">
              {assessed.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}
          {assessed && ai.data.journal && <p className="text-xs text-zinc-500">{t('aiNote.willNote')}</p>}
        </div>
      )}
      <fieldset className="flex flex-wrap gap-2">
        <legend className="mb-2 text-sm font-semibold">{t('health.title')}</legend>
        {PROJECT_HEALTH.map((k) => (
          <label key={k} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-full px-3 text-sm ${kind === k ? HEALTH_STYLE[k] : 'border border-zinc-300 dark:border-zinc-700'}`}>
            <input type="radio" name="health" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
            {t(`health.${k}` as MessageKey)}
          </label>
        ))}
      </fieldset>
      <div className="space-y-1">
        <label htmlFor="health-note" className="block text-sm font-medium">{t('health.note')}</label>
        <textarea
          id="health-note"
          value={note}
          maxLength={HEALTH_NOTE_MAX}
          rows={6}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('health.notePlaceholder')}
          className="block w-full max-w-3xl rounded-lg border border-zinc-300 bg-white px-3 py-2 text-[15px] leading-relaxed dark:border-zinc-700 dark:bg-zinc-900"
          data-health-note-input=""
        />
        <p className="max-w-3xl text-right text-xs text-zinc-500 tabular-nums">{note.length} / {HEALTH_NOTE_MAX}</p>
      </div>
      <div className="max-w-3xl space-y-2" data-health-image-edit="">
        <ProjectPhotoPicker label={t('health.image')} hint={t('health.imageHint')} value={shown} onChange={(v) => setImage(v)} />
        {shown && <FocusPicker src={shown} value={focus} onChange={setFocus} />}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={save} data-health-save="">{t('common.save')}</Button>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        {h && (
          <Button variant="danger" onClick={() => (setHealth(project, null, meId), onClose())}>
            {t('health.clear')}
          </Button>
        )}
      </div>
    </section>
  );
}

type Focus = { x: number; y: number };
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * 0.322.1: Bildpunkt wählen – das ganze Bild mit Fadenkreuz; Klicken oder Ziehen setzt den Punkt, der in jedem Ausschnitt
 * sichtbar bleibt (Pfeiltasten: 5 %, mit Umschalt 1 %). Daneben die Ausschnitte für Desktop und Handy.
 */
function FocusPicker({ src, value, onChange }: { src: string; value: Focus; onChange: (f: Focus) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef(false);
  const at = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    onChange({ x: clamp(((e.clientX - r.left) / r.width) * 100), y: clamp(((e.clientY - r.top) / r.height) * 100) });
  };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 5;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    onChange({ x: clamp(value.x + d[0]!), y: clamp(value.y + d[1]!) });
  };
  return (
    <div className="space-y-2" data-health-focus="">
      <p className="text-sm font-medium">{t('health.focus')}</p>
      <p className="text-xs text-zinc-500">{t('health.focusHint')}</p>
      <div className="flex flex-wrap items-start gap-4">
        <div
          ref={box}
          role="group"
          tabIndex={0}
          aria-label={t('health.focusAlt', { x: value.x, y: value.y })}
          onKeyDown={key}
          onPointerDown={(e) => { drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); at(e); }}
          onPointerMove={(e) => drag.current && at(e)}
          onPointerUp={() => (drag.current = false)}
          className="relative w-full max-w-md cursor-crosshair touch-none overflow-hidden rounded-xl select-none focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
          data-health-focus-box=""
        >
          <img src={src} alt="" draggable={false} className="block w-full" />
          <span aria-hidden className="pointer-events-none absolute size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_2px_rgba(0,0,0,0.45)]" style={{ left: `${value.x}%`, top: `${value.y}%` }}>
            <span className="absolute top-1/2 left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" />
          </span>
        </div>
        <div className="flex items-start gap-3">
          <figure className="space-y-1">
            <img src={src} alt="" className="aspect-[4/3] w-36 rounded-lg object-cover" style={focusStyle(value.x, value.y)} />
            <figcaption className="text-xs text-zinc-500">{t('health.focusDesktop')}</figcaption>
          </figure>
          <figure className="space-y-1">
            <img src={src} alt="" className="aspect-[16/9] w-36 rounded-lg object-cover" style={focusStyle(value.x, value.y)} />
            <figcaption className="text-xs text-zinc-500">{t('health.focusPhone')}</figcaption>
          </figure>
        </div>
      </div>
    </div>
  );
}
