/**
 * 0.155 (ADR 0157): Signals from the tools on the project overview – one optional card per source. Each signal
 * indicates the source, the occasion, the destination, the time and (via `kind`/`id`) the way to the content.
 * The same object is displayed once per card with all the reasons. Only visible, filtered like the originals;
 * no signal from a disconnected tool.
 */
export const OVERVIEW_CARDS = ['schedule', 'budget', 'time', 'docs', 'goals', 'people'] as const;
export type OverviewCard = (typeof OVERVIEW_CARDS)[number];
/** Tool that feeds a card (assignments supplement the dates when “assignments” are switched on) */
export const OVERVIEW_CARD_TOOL: Record<OverviewCard, string> = { schedule: 'events', budget: 'budget', time: 'time', docs: 'docs', goals: 'goals', people: 'people' };

export type SignalReason =
  | 'today'
  | 'tomorrow'
  | 'openShifts'
  | 'openShift'
  | 'openCommitments'
  | 'overPlan'
  | 'costOpen'
  | 'missingRates'
  | 'reviewDue'
  | 'goalDue'
  | 'riskReview'
  | 'riskNoMeasure'
  | 'roleOpen';

export interface SignalItemDto {
  kind: 'event' | 'shift' | 'line' | 'report' | 'page' | 'goal' | 'risk' | 'role';
  id: string;
  title: string;
  /** Relevant date (date, examination, due date) */
  day: string | null;
  /** Time for events/timed operations */
  time: string | null;
  reasons: { reason: SignalReason; n?: number }[];
  /** Roles: the occasion where the role is missing (task or event) – that is where the line leads */
  target?: { kind: 'task' | 'event'; id: string; title: string };
  /**
   * ADR 0168 (W2): appropriate action – only set if the person is allowed to perform it (assignments only
   * planners, costs/sets only line, roles only with personal data right).
   */
  action?: 'assign' | 'costs' | 'rates' | 'fillRole';
}

export interface SignalCardDto {
  card: OverviewCard;
  /** complete list (maximum 50); `total` = all hits */
  items: SignalItemDto[];
  total: number;
  /** G156-01: Start of this part in the total stock (pages of 50 each) */
  offset: number;
}

export interface ProjectSignalsDto {
  /** effective cards in order (set or pre-selected from the tools) */
  cards: OverviewCard[];
  /** Cards that can be selected by the line (tools connected) */
  available: OverviewCard[];
  /** true = set by the line; false = pre-selection */
  configured: boolean;
  /** only filled cards, in the order of `cards` */
  signals: SignalCardDto[];
}
