import { BadgeCheck, CalendarDays, Contact, FileText, Folder, HandHelping, Inbox, LayoutDashboard, LandPlot, ListChecks, MessagesSquare, NotebookPen, Target, Timer, Vote, Wallet, type LucideIcon } from 'lucide-react';
import type { Tool } from './Overview.js';

/**
 * 0.200.0: one symbol per tool – everywhere the same (toolbar, command palette, “Manage tools”) so that it can
 * be recognized quickly.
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
