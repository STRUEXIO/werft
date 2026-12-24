import { DATA_TOOLS, GUEST_CHOICES, GUEST_TOOLS, LINK_CHOICES, MATERIAL_TOOLS, MEMBER_TOOLS, type ScopeTool } from '@werft/domain';
import type { AreaDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { areaTree } from '../areas/AreaBar.js';

/**
 * ADR 0235–0237: Werkzeuge und Bereiche für Gäste, Projektlinks und Zugangsprofile von Mitgliedern. Aufgaben sind immer
 * dabei. `null` = die übliche Vorgabe: für Mitglieder alle Werkzeuge, für Gäste und Links alle üblichen Gast-Werkzeuge
 * OHNE Datenwerkzeuge (Personen, Eingang, Budget, Einsatzplanung – die stehen immer ausdrücklich in der Liste).
 * Zur Wahl stehen nur Werkzeuge, die im Projekt zugeschaltet sind – die übrigen behalten ihren Stand.
 */
export type ToolChoice = ScopeTool[] | null;
export type ToolKind = 'guest' | 'link' | 'member';

const KINDS: Record<ToolKind, { order: readonly ScopeTool[]; full: readonly ScopeTool[] }> = {
  guest: { order: GUEST_CHOICES, full: GUEST_TOOLS },
  link: { order: LINK_CHOICES, full: GUEST_TOOLS },
  member: { order: MEMBER_TOOLS, full: MEMBER_TOOLS },
};

/** Wählbare Werkzeuge in fester Reihenfolge (nur im Projekt zugeschaltete) */
export function toolChoices(projectTools: readonly string[], kind: ToolKind = 'guest'): ScopeTool[] {
  return KINDS[kind].order.filter((x) => projectTools.includes(x));
}
export const guestToolChoices = (projectTools: readonly string[]) => toolChoices(projectTools, 'guest');
export const memberToolChoices = (projectTools: readonly string[]) => toolChoices(projectTools, 'member');

/** Bestand (ADR 0063): „Material aus“ heißt: Material-Werkzeuge abgewählt */
export function toolChoiceOf(tools: ScopeTool[] | null | undefined, material = true, kind: ToolKind = 'guest'): ToolChoice {
  if (material) return tools ?? null;
  const base = tools ?? [...KINDS[kind].full];
  return base.filter((x) => !(MATERIAL_TOOLS as readonly string[]).includes(x));
}

export const allowsTool = (value: ToolChoice, tool: ScopeTool, kind: ToolKind = 'guest') => (value ? value.includes(tool) : KINDS[kind].full.includes(tool));

export function toggleTool(value: ToolChoice, tool: ScopeTool, on: boolean, kind: ToolKind = 'guest'): ToolChoice {
  const { order, full } = KINDS[kind];
  const set = new Set<ScopeTool>(value ?? full);
  if (on) set.add(tool);
  else set.delete(tool);
  const next = order.filter((x) => set.has(x));
  return next.length === full.length && full.every((x) => set.has(x)) ? null : next;
}

/** Kurztext für Zusammenfassungen: „Aufgaben, Notizen, Termine“ – in der Reihenfolge der Werkzeugleiste (`order`) */
export function toolsText(value: ToolChoice, choices: ScopeTool[], order: readonly string[] = ['tasks', ...choices], kind: ToolKind = 'guest'): string {
  const shown = order.filter((x): x is ScopeTool => (choices as string[]).includes(x) && allowsTool(value, x as ScopeTool, kind));
  return [t('tools.tasks'), ...shown.map((x) => t(`tools.${x}`))].join(', ');
}

/** Für die Vorschau „So sieht diese Person das Projekt“ (`:w=` in der Vorschau-Kennung) */
export const toolsPreview = (value: ToolChoice) => (value ? value.join(',') : null);

const isData = (x: string) => (DATA_TOOLS as readonly string[]).includes(x);

export function ToolPicker({ choices, value, onChange, name = 'guest-tools', kind = 'guest' }: { choices: ScopeTool[]; value: ToolChoice; onChange: (v: ToolChoice) => void; name?: string; kind?: ToolKind }) {
  if (!choices.length) return null;
  const plain = choices.filter((x) => !isData(x));
  const data = choices.filter(isData);
  const box = (x: ScopeTool) => (
    <label key={x} className="flex min-h-10 items-center gap-2 text-sm">
      <input type="checkbox" checked={allowsTool(value, x, kind)} onChange={(e) => onChange(toggleTool(value, x, e.target.checked, kind))} data-guest-tool={x} /> {t(`tools.${x}`)}
    </label>
  );
  const sensitive = kind !== 'member' && data.some((x) => allowsTool(value, x, kind));
  return (
    <fieldset className="space-y-1" data-tool-picker={name}>
      <legend className="text-sm font-medium">{t('guests.tools')}</legend>
      <p className="text-xs text-zinc-500">{t('guests.toolsHint')}</p>
      <label className="flex min-h-10 items-center gap-2 text-sm text-zinc-500">
        <input type="checkbox" checked disabled /> {t('tools.tasks')}
      </label>
      {plain.map(box)}
      {data.length > 0 && (
        <div className="mt-1 space-y-1 border-t border-zinc-100 pt-2 dark:border-zinc-800" data-tool-data="">
          <p className="text-xs text-zinc-500">{t(kind === 'member' ? 'guests.toolsDataMember' : kind === 'link' ? 'guests.toolsDataLink' : 'guests.toolsData')}</p>
          {data.map(box)}
          {sensitive && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200" data-tool-warning="">{t('guests.toolsDataWarning')}</p>}
        </div>
      )}
    </fieldset>
  );
}

/** Bereiche wählen (samt Unterbereichen); Bereiche „nur fürs Team“ sind für Gäste ohnehin verborgen */
export function AreaChoice({ areas, value, onChange }: { areas: AreaDto[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <ul className="ml-6 space-y-0.5">
      {areaTree(areas).map(({ area, depth }) => (
        <li key={area.id} style={{ paddingLeft: depth * 16 }}>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={value.includes(area.id)} onChange={(e) => onChange(e.target.checked ? [...value, area.id] : value.filter((x) => x !== area.id))} data-area-choice={area.id} />
            {area.name}
            {area.visibility === 'team' && <span className="text-xs text-zinc-500">({t('areas.teamOnly')})</span>}
          </label>
        </li>
      ))}
    </ul>
  );
}
