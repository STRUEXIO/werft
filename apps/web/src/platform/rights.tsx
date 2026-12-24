import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ProjectDto } from '@werft/contracts';

/**
 * The server checks everything itself; the interface only offers what can be done. Guests and members with
 * access profile: View / comment / execute / edit - never delete, set or invite guests.
 */
export interface Rights {
  guest: boolean;
  lead: boolean;
  /** Structure and settings (lists, sections, labels, areas, tools) */
  manage: boolean;
  /** Tasks, files, editing pages */
  edit: boolean;
  /** ADR 0063: Complete/Reopen Tasks, Set Status, Check Checklists (Execute Level and More) */
  execute: boolean;
  /** Comments, Responses, Chat, Reactions */
  comment: boolean;
  /** Unloading and waste paper bin */
  remove: boolean;
}

export function rightsOf(p: Pick<ProjectDto, 'role' | 'guest' | 'preview' | 'limits'> & { archived?: boolean } | null | undefined): Rights {
  if (!p) return FULL;
  // ADR 0122: archived = read only for everyone (the line restores via the note)
  if (p.archived) return { guest: p.role === 'guest', lead: p.role === 'lead', manage: false, edit: false, execute: false, comment: false, remove: false };
  // P21: Preview “View as a Guest” – just read
  if (p.preview) return { guest: true, lead: false, manage: false, edit: false, execute: false, comment: false, remove: false };
  if (p.role !== 'guest') {
    // ADR 0063: Member with access profile – level as with guests, administration only with “edit”
    const stage = p.role === 'member' ? p.limits?.access : undefined;
    if (!stage || stage === 'edit') return { ...FULL, lead: p.role === 'lead' };
    return { guest: false, lead: false, manage: false, edit: false, execute: stage === 'execute', comment: stage !== 'view', remove: false };
  }
  const level = p.guest?.access ?? 'view';
  return { guest: true, lead: false, manage: false, edit: level === 'edit', execute: level === 'edit' || level === 'execute', comment: level !== 'view', remove: false };
}

const FULL: Rights = { guest: false, lead: false, manage: true, edit: true, execute: true, comment: true, remove: true };
const Ctx = createContext<Rights>(FULL);

export function RightsProvider({ project, children }: { project: Pick<ProjectDto, 'role' | 'guest' | 'preview' | 'limits' | 'archived'>; children: ReactNode }) {
  // Stable value: otherwise, every redrawing of the project page redraws all lines (measurement report P5)
  const { role, guest, preview, limits, archived } = project;
  const value = useMemo(() => rightsOf({ role, guest, preview, limits, archived }), [role, guest?.access, guest?.wholeProject, preview, limits?.access, archived]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useRights = () => useContext(Ctx);
