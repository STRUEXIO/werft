/**
 * W03/W04: display of list and board – values without zod, so the task list can read them at start without carrying
 * zod in the start package (F13). The zod schemas for the API stay in projects.ts.
 */
/** W03/W04: Presentation – information that can be inserted/removed (warnings such as overdue/waited always remain visible) */
export const DISPLAY_PROPS = ['due', 'people', 'labels', 'progress', 'activity', 'cover'] as const;
export type DisplayProp = (typeof DISPLAY_PROPS)[number];
export const BOARD_MODES = ['compact', 'normal', 'visual'] as const;
export type BoardMode = (typeof BOARD_MODES)[number];
export type StatusDisplay = 'none' | 'icon' | 'title' | 'both';
export interface ListDisplay {
  heading?: 'icon' | 'title' | 'both';
  rowColor?: 'none' | 'status' | 'list';
  tint?: boolean;
  status?: StatusDisplay;
  density: 'compact' | 'comfortable';
  /** Title multi-line instead of cut off */
  wrap: boolean;
  props: DisplayProp[];
}
export type ColumnColorMode = 'column' | 'title' | 'both' | 'icon';
export interface BoardDisplay {
  colorMode?: ColumnColorMode;
  status?: Exclude<StatusDisplay, 'none'>;
  mode: BoardMode;
  props: DisplayProp[];
}
export interface ProjectDisplayDto {
  list: ListDisplay;
  board: BoardDisplay;
}

/** Initial state without project specification: as before (generous, everything except cover picture in the list) */
export const DEFAULT_DISPLAY: ProjectDisplayDto = {
  list: { density: 'comfortable', wrap: false, props: ['due', 'people', 'labels', 'progress', 'activity'] },
  board: { mode: 'normal', props: ['due', 'people', 'labels', 'progress', 'activity', 'cover'] },
};

/**
 * F13: the same checks as `listDisplaySchema`/`boardDisplaySchema`, without zod – the task list reads the personal
 * display from browser storage on start. Unknown keys are dropped (like zod's object parsing); invalid gives null.
 */
const oneOf = <T extends string>(v: unknown, all: readonly T[]): v is T => typeof v === 'string' && (all as readonly string[]).includes(v);
function displayProps(v: unknown): DisplayProp[] | null {
  return Array.isArray(v) && v.length <= DISPLAY_PROPS.length && v.every((x) => oneOf(x, DISPLAY_PROPS)) ? [...(v as DisplayProp[])] : null;
}
function optional<T extends string>(v: unknown, all: readonly T[]): T | undefined | null {
  return v === undefined ? undefined : oneOf(v, all) ? v : null;
}
export function readListDisplay(raw: unknown): ListDisplay | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const heading = optional(r.heading, ['icon', 'title', 'both'] as const);
  const rowColor = optional(r.rowColor, ['none', 'status', 'list'] as const);
  const status = optional(r.status, ['none', 'icon', 'title', 'both'] as const);
  const props = displayProps(r.props);
  if (heading === null || rowColor === null || status === null || !props) return null;
  if (!oneOf(r.density, ['compact', 'comfortable'] as const) || typeof r.wrap !== 'boolean' || (r.tint !== undefined && typeof r.tint !== 'boolean')) return null;
  return { ...(heading ? { heading } : {}), ...(rowColor ? { rowColor } : {}), ...(r.tint !== undefined ? { tint: r.tint as boolean } : {}), ...(status ? { status } : {}), density: r.density, wrap: r.wrap, props };
}
export function readBoardDisplay(raw: unknown): BoardDisplay | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const colorMode = optional(r.colorMode, ['column', 'title', 'both', 'icon'] as const);
  const status = optional(r.status, ['icon', 'title', 'both'] as const);
  const props = displayProps(r.props);
  if (colorMode === null || status === null || !props || !oneOf(r.mode, BOARD_MODES)) return null;
  return { ...(colorMode ? { colorMode } : {}), ...(status ? { status } : {}), mode: r.mode, props };
}
