import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { PlanColor, PlanElement, PlanSeatingDto } from '@werft/contracts';
import { effectiveElement, markerNumbers, rowSeatSize, seatPositions, SEAT_R } from '@werft/domain';

/**
 * ADR 0357: a plan as SVG – the same drawing in the editor, in the preview card and behind the link. The sheet
 * also remains bright (like paper) in dark mode, so that floor plans and colors look the same as in the PDF.
 */
export const PLAN_COLORS_CSS: Record<PlanColor, { fill: string; stroke: string }> = {
  neutral: { fill: '#f4f4f5', stroke: '#52525b' },
  blue: { fill: '#dbeafe', stroke: '#2563eb' },
  green: { fill: '#dcfce7', stroke: '#15803d' },
  amber: { fill: '#fef3c7', stroke: '#b45309' },
  red: { fill: '#fee2e2', stroke: '#b91c1c' },
  violet: { fill: '#ede9fe', stroke: '#6d28d9' },
};

export interface PlanLike {
  width: number;
  height: number;
  grid: boolean;
  elements: readonly PlanElement[];
  backgroundUrl: string | null;
  /** ADR 0357 part 2: guest-list tables (names, seats, occupancy) of the plan's event */
  seating?: PlanSeatingDto | null;
}
export type ShownElement = ReturnType<typeof effectiveElement<PlanElement>>;

function Label({ text, y = 0, size, max, bold = true, color = '#18181b' }: { text: string; y?: number; size: number; max: number; bold?: boolean; color?: string }) {
  if (!text) return null;
  // Shorten roughly so that long names do not cross the table (width ≈ 0.55 × font size per character)
  const fit = Math.max(1, Math.floor(max / (size * 0.56)));
  const shown = text.length > fit ? `${text.slice(0, Math.max(1, fit - 1))}…` : text;
  return (
    <text y={y} textAnchor="middle" dominantBaseline="central" fontSize={size} fontWeight={bold ? 600 : 400} fill={color} style={{ pointerEvents: 'none', userSelect: 'none' }}>
      {shown}
    </text>
  );
}

export function ElementShape({ e, number }: { e: ShownElement; number?: number }) {
  const c = PLAN_COLORS_CSS[e.color] ?? PLAN_COLORS_CSS.neutral;
  const fs = Math.max(9, Math.min(22, Math.min(e.w, e.h) * 0.24));
  const seats = seatPositions(e);
  // Tables of the guest list: occupied seats filled, including “6/8” instead of “who”
  const taken = Math.min(seats.length, e.taken ?? 0);
  const seatFill = (i: number) => (i < taken ? c.stroke : '#fff');
  const second = e.taken !== null ? `${e.taken}/${e.seats}` : e.who;
  switch (e.kind) {
    case 'round':
      return (
        <>
          {seats.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={SEAT_R} fill={seatFill(i)} stroke={c.stroke} strokeWidth={1.2} />)}
          <circle r={e.w / 2} fill={c.fill} stroke={c.stroke} strokeWidth={1.5} />
          <Label text={e.label} y={second ? -fs * 0.45 : 0} size={fs} max={e.w * 0.85} />
          <Label text={second} y={fs * 0.75} size={fs * 0.75} max={e.w * 0.85} bold={false} color="#52525b" />
        </>
      );
    case 'rect':
    case 'stage':
      return (
        <>
          {e.kind === 'rect' && seats.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={SEAT_R} fill={seatFill(i)} stroke={c.stroke} strokeWidth={1.2} />)}
          <rect x={-e.w / 2} y={-e.h / 2} width={e.w} height={e.h} rx={e.kind === 'stage' ? 2 : 4} fill={c.fill} stroke={c.stroke} strokeWidth={1.5} />
          <Label text={e.label} y={second ? -fs * 0.45 : 0} size={fs} max={e.w * 0.9} />
          <Label text={second} y={fs * 0.75} size={fs * 0.75} max={e.w * 0.9} bold={false} color="#52525b" />
        </>
      );
    case 'row': {
      const q = rowSeatSize(e);
      return (
        <>
          <rect x={-e.w / 2} y={-e.h / 2} width={e.w} height={e.h} fill="transparent" />
          {seats.map((p, i) => <rect key={i} x={p.x - q / 2} y={-q / 2} width={q} height={q} rx={2} fill="#fff" stroke={c.stroke} strokeWidth={1.2} />)}
          <Label text={e.label} y={-(q / 2 + 9)} size={11} max={Math.max(e.w, 60)} color={c.stroke} />
        </>
      );
    }
    case 'area':
      return (
        <>
          <rect x={-e.w / 2} y={-e.h / 2} width={e.w} height={e.h} fill={c.fill} fillOpacity={0.25} stroke={c.stroke} strokeWidth={1.5} strokeDasharray="8 5" />
          {e.label && (
            <text x={-e.w / 2 + 6} y={-e.h / 2 + 16} fontSize={13} fontWeight={600} fill={c.stroke} style={{ pointerEvents: 'none', userSelect: 'none' }}>
              {e.label}
            </text>
          )}
        </>
      );
    case 'wall':
      return <rect x={-e.w / 2} y={-e.h / 2} width={e.w} height={e.h} fill="#3f3f46" />;
    case 'marker': {
      const r = Math.max(e.w, e.h) / 2;
      return (
        <>
          <circle r={r} fill={c.stroke} />
          <Label text={String(number ?? '')} size={Math.max(9, r * 1.1)} max={r * 1.8} color="#fff" />
        </>
      );
    }
    case 'text':
      return (
        <>
          <rect x={-e.w / 2} y={-e.h / 2} width={e.w} height={e.h} fill="transparent" />
          <Label text={e.label} size={Math.max(10, Math.min(48, e.h * 0.7))} max={Math.max(e.w, 40)} color={c.stroke} />
        </>
      );
  }
}

export function PlanCanvas({
  plan,
  selected,
  onElementDown,
  onBackgroundDown,
  overlay,
  className = '',
  thumb = false,
  title,
  svgRef,
}: {
  plan: PlanLike;
  selected?: ReadonlySet<string>;
  onElementDown?: (e: ReactPointerEvent<SVGGElement>, el: PlanElement) => void;
  onBackgroundDown?: (e: ReactPointerEvent<SVGSVGElement>) => void;
  overlay?: ReactNode;
  className?: string;
  thumb?: boolean;
  title?: string;
  svgRef?: (n: SVGSVGElement | null) => void;
}) {
  const numbers = markerNumbers(plan.elements);
  const shown = plan.elements.map((el) => effectiveElement(el, plan.seating?.tables));
  const bg = plan.backgroundUrl ? (thumb ? `${plan.backgroundUrl}${plan.backgroundUrl.includes('?') ? '&' : '?'}size=thumb` : plan.backgroundUrl) : null;
  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${plan.width} ${plan.height}`}
      className={`block bg-white ${className}`}
      role="img"
      aria-label={title}
      onPointerDown={onBackgroundDown}
      style={{ touchAction: onElementDown ? 'none' : undefined }}
      data-plan-canvas=""
    >
      {bg && <image href={bg} x={0} y={0} width={plan.width} height={plan.height} preserveAspectRatio="none" />}
      {!bg && plan.grid && (
        <>
          <defs>
            <pattern id="plan-grid" width={50} height={50} patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#e4e4e7" strokeWidth={1} />
            </pattern>
          </defs>
          <rect width={plan.width} height={plan.height} fill="url(#plan-grid)" />
        </>
      )}
      {shown.map((el) => (
        <g
          key={el.id}
          transform={`translate(${el.x} ${el.y}) rotate(${el.rot})`}
          onPointerDown={onElementDown ? (ev) => onElementDown(ev, plan.elements.find((x) => x.id === el.id)!) : undefined}
          style={{ cursor: onElementDown ? 'move' : undefined }}
          data-plan-element={el.id}
          data-plan-kind={el.kind}
          data-plan-table={el.table ? el.table.id : undefined}
          data-selected={selected?.has(el.id) ? '' : undefined}
        >
          <ElementShape e={el} number={numbers.get(el.id)} />
          {selected?.has(el.id) && <rect x={-el.w / 2 - 4} y={-el.h / 2 - 4} width={el.w + 8} height={el.h + 8} fill="none" stroke="#ea580c" strokeWidth={2} strokeDasharray="6 4" style={{ pointerEvents: 'none' }} />}
        </g>
      ))}
      {overlay}
    </svg>
  );
}
