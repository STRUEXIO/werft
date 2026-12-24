import { Armchair, BrickWall, Circle, MapPin, Presentation, RectangleHorizontal, SquareDashed, Type, type LucideIcon } from 'lucide-react';
import type { PlanKind } from '@werft/contracts';

/** ADR 0357: Order of the bar and one symbol per type */
export const PALETTE: readonly PlanKind[] = ['round', 'rect', 'row', 'stage', 'area', 'marker', 'text', 'wall'];
export const KIND_ICONS: Record<PlanKind, LucideIcon> = { round: Circle, rect: RectangleHorizontal, row: Armchair, stage: Presentation, area: SquareDashed, marker: MapPin, text: Type, wall: BrickWall };
