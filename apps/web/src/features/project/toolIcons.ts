import { BadgeCheck, CalendarDays, Contact, FileText, Folder, HandHelping, Inbox, LayoutDashboard, LandPlot, ListChecks, MessagesSquare, NotebookPen, Target, Timer, Vote, Wallet, type LucideIcon } from 'lucide-react';
import type { Tool } from './Overview.js';

/**
 * 0.200.0: ein Symbol je Werkzeug – überall gleich (Werkzeugleiste, Befehlspalette, „Werkzeuge verwalten“), damit man
 * es schnell wiedererkennt. Abgenommen am 17.11.2026.
 */
export const TOOL_ICONS: Record<Tool, LucideIcon> = {
  journal: NotebookPen,
  tasks: ListChecks,
  docs: FileText,
  talk: MessagesSquare,
  approvals: BadgeCheck,
  events: CalendarDays,
  resources: HandHelping,
  files: Folder,
  people: Contact,
  overview: LayoutDashboard,
  intake: Inbox,
  budget: Wallet,
  goals: Target,
  polls: Vote,
  plans: LandPlot,
  time: Timer,
};
