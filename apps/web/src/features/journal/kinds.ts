import { BadgeCheck, CalendarClock, CheckSquare, CircleAlert, FileText, FlaskConical, FolderOpen, Gavel, Lightbulb, Link2, Mail, MessageCircle, MessagesSquare, NotebookPen, NotebookText, Phone, Quote, ShieldAlert, Target, Users } from 'lucide-react';
import type { JournalKind } from '@werft/contracts';

/** Symbole und Farben der Journalarten – intern und in der grafischen Gastansicht (ADR 0214) gleich. */
export const kindIcons = { test: FlaskConical, insight: Lightbulb, quote: Quote, update: NotebookPen, email: Mail, meeting: Users, call: Phone, decision: Gavel, issue: CircleAlert } satisfies Record<JournalKind, typeof NotebookPen>;
export const kindColors: Record<JournalKind, string> = { test: 'text-sky-800 bg-sky-50 dark:text-sky-200 dark:bg-sky-950', insight: 'text-amber-800 bg-amber-50 dark:text-amber-200 dark:bg-amber-950', quote: 'text-indigo-800 bg-indigo-50 dark:text-indigo-200 dark:bg-indigo-950', update: 'text-teal-700 bg-teal-50 dark:text-teal-300 dark:bg-teal-950', email: 'text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-950', meeting: 'text-violet-700 bg-violet-50 dark:text-violet-300 dark:bg-violet-950', call: 'text-cyan-700 bg-cyan-50 dark:text-cyan-300 dark:bg-cyan-950', decision: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950', issue: 'text-amber-800 bg-amber-50 dark:text-amber-300 dark:bg-amber-950' };
/** Farbiger Rand links für die grafische Karte */
export const kindAccent: Record<JournalKind, string> = { test: 'border-l-sky-500', insight: 'border-l-amber-500', quote: 'border-l-indigo-500', update: 'border-l-teal-600', email: 'border-l-blue-600', meeting: 'border-l-violet-600', call: 'border-l-cyan-600', decision: 'border-l-emerald-600', issue: 'border-l-amber-600' };

/** ADR 0216: Symbole der verknüpften Arten für die Gastansicht (ohne die schwere Verknüpfungsoberfläche) */
const LINK_ICONS: Record<string, typeof NotebookPen> = { task: CheckSquare, comment: MessageCircle, page: NotebookText, file: FileText, folder: FolderOpen, topic: MessagesSquare, event: CalendarClock, decision: Gavel, approval: BadgeCheck, goal: Target, risk: ShieldAlert };
export const linkIcon = (kind: string) => LINK_ICONS[kind] ?? Link2;
