import { and, eq, inArray } from 'drizzle-orm';
import type { AccessExplanationDto } from '@werft/contracts';
import { GUEST_TOOLS, isLinkGuestEmail, MEMBER_TOOLS, normalizeGuestTools, normalizeMemberTools } from '@werft/domain';
import { notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';

/**
 * ADR 0103: „Warum hat diese Person Zugriff?“ – erklärt jede Zugriffsquelle (Projektrolle, Team eines Bereichs,
 * Koordination, Zugangsprofil, Freigaben, Befristung, Projektlink) und was verborgen bleibt. Fachrollen werden genannt,
 * ändern aber keine Rechte. Liest nur; dieselben Tabellen wie `accessFor`, damit Erklärung und Prüfung übereinstimmen.
 */
/** ADR 0235: Namen der wählbaren Werkzeuge */
const TOOL_NAME: Record<string, string> = { overview: 'Übersicht', docs: 'Notizen', files: 'Dateien', talk: 'Gespräche', journal: 'Projektjournal', events: 'Termine', approvals: 'Freigaben', goals: 'Ziele & Risiken', time: 'Zeit', intake: 'Eingang', budget: 'Budget', people: 'Personen', resources: 'Einsätze' };
const STAGE: Record<string, string> = { view: 'nur ansehen', comment: 'ansehen und kommentieren', execute: 'zugewiesene Arbeit ausführen', edit: 'bearbeiten' };

/** `forLead`: Namen verborgener Teambereiche nur für die Projektleitung – wer sie nicht sieht, erfährt sie auch hier nicht */
export async function explainAccess(projectId: string, userId: string, forLead = true): Promise<AccessExplanationDto> {
  const [m] = await db
    .select({ pm: schema.projectMember, name: schema.user.name, email: schema.user.email })
    .from(schema.projectMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId))
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  if (!m) throw notFound('Diese Person gehört nicht (mehr) zum Projekt.');
  const pm = m.pm;
  const [project] = await db.select().from(schema.project).where(eq(schema.project.id, projectId));
  const [wm] = await db.select({ role: schema.workspaceMember.role }).from(schema.workspaceMember).where(and(eq(schema.workspaceMember.workspaceId, pm.workspaceId), eq(schema.workspaceMember.userId, userId)));
  const areas = await db.select({ id: schema.area.id, name: schema.area.name, parentId: schema.area.parentId, visibility: schema.area.visibility }).from(schema.area).where(eq(schema.area.projectId, projectId));
  const areaName = new Map(areas.map((a) => [a.id, a.name]));
  const teams = await db.select({ areaId: schema.areaMember.areaId, role: schema.areaMember.role }).from(schema.areaMember).where(and(eq(schema.areaMember.projectId, projectId), eq(schema.areaMember.userId, userId)));
  const reasons: AccessExplanationDto['reasons'] = [];
  const link = isLinkGuestEmail(m.email);

  if (wm?.role === 'admin') reasons.push({ kind: 'workspace', text: 'Administration der Arbeitsgruppe – verwaltet Personen und Einstellungen; Inhalte sieht sie nur als Mitglied dieses Projekts.' });
  else if (wm && wm.role !== 'guest') reasons.push({ kind: 'workspace', text: 'Mitglied der Arbeitsgruppe.' });

  let summary: string;
  if (pm.role === 'lead') {
    reasons.push({ kind: 'project', text: 'Projektleitung: sieht alles im Projekt (auch Bereiche „nur fürs Team“, aber keine privaten Bereiche anderer) und verwaltet Mitglieder, Werkzeuge und Freigaben.' });
    summary = 'Sieht und bearbeitet das ganze Projekt.';
  } else if (pm.role === 'member') {
    reasons.push({ kind: 'project', text: 'Projektmitglied: sieht das Projekt außer Bereichen „nur fürs Team“, in deren Team sie nicht ist.' });
    for (const t of teams) {
      const n = areaName.get(t.areaId) ?? 'Bereich';
      reasons.push(t.role === 'lead' ? { kind: 'coordinate', text: `Koordiniert den Bereich „${n}“ (Bereichsleitung): verwaltet Team und Unterbereiche.` } : { kind: 'team', text: `Im Team des Bereichs „${n}“.` });
    }
    summary = pm.guestAccess && pm.guestAccess !== 'edit' ? `Arbeitet im Projekt mit – Stufe: ${STAGE[pm.guestAccess]}.` : 'Arbeitet im Projekt mit.';
  } else {
    const grants = await db.select({ areaId: schema.projectGrant.areaId }).from(schema.projectGrant).where(and(eq(schema.projectGrant.projectId, projectId), eq(schema.projectGrant.userId, userId)));
    reasons.push({ kind: link ? 'link' : 'project', text: link ? 'Über einen Projektlink beigetreten (Name selbst angegeben, ohne E-Mail).' : 'Gast: eingeladen, sieht nur Freigegebenes.' });
    reasons.push({ kind: 'grant', text: pm.guestWhole ? 'Freigabe: ganzes Projekt (ohne Bereiche „nur fürs Team“).' : grants.length ? `Freigabe: Bereiche ${grants.map((g) => `„${areaName.get(g.areaId) ?? 'Bereich'}“`).join(', ')} samt Unterbereichen.` : 'Freigabe: nur einzelne Aufgaben.' });
    summary = `Gast – ${STAGE[pm.guestAccess ?? 'view']}.`;
    if (pm.guestUntil) reasons.push({ kind: 'until', text: `Befristet bis einschließlich ${pm.guestUntil.split('-').reverse().join('.')}.` });
  }
  if (pm.role !== 'lead') {
    if (pm.guestAccess && (pm.role === 'guest' || pm.guestAccess !== 'edit')) reasons.push({ kind: 'profile', text: `Stufe: ${STAGE[pm.guestAccess]}.` });
    if (pm.guestOnlyAssigned) reasons.push({ kind: 'profile', text: pm.scopeCreated ? 'Nur eigene Aufgaben: zugewiesene und selbst angelegte.' : 'Nur eigene Aufgaben: zugewiesene.' });
    if (!pm.scopeMaterial) reasons.push({ kind: 'profile', text: 'Ohne Material: keine Dateien, Notizen und Gespräche – nur Aufgaben.' });
    // ADR 0235/0236: Werkzeugauswahl (Gäste bzw. Zugangsprofil)
    const all: readonly string[] = pm.role === 'guest' ? GUEST_TOOLS : MEMBER_TOOLS;
    const tools: readonly string[] | null = pm.role === 'guest' ? normalizeGuestTools(pm.guestTools) : normalizeMemberTools(pm.guestTools);
    if (tools) {
      const off = all.filter((x) => !tools.includes(x)).map((x) => TOOL_NAME[x]);
      reasons.push({ kind: 'profile', text: tools.length ? `Werkzeuge: Aufgaben, ${tools.map((x) => TOOL_NAME[x]).join(', ')} – nicht: ${off.join(', ')}.` : `Werkzeuge: nur Aufgaben – nicht: ${off.join(', ')}.` });
    }
    if (pm.scopeIntake === 'assigned') reasons.push({ kind: 'profile', text: 'Eingang: nur Vorgänge, die dieser Person zugewiesen sind.' });
    const granted = await db.select({ id: schema.taskGrant.taskId }).from(schema.taskGrant).where(and(eq(schema.taskGrant.projectId, projectId), eq(schema.taskGrant.userId, userId)));
    if (granted.length) reasons.push({ kind: 'tasks', text: granted.length === 1 ? 'Eine Aufgabe ist einzeln freigegeben.' : `${granted.length} Aufgaben sind einzeln freigegeben.` });
    // verborgen: Bereiche „nur fürs Team“ ohne Teamzugehörigkeit (für Gäste immer)
    const inTeam = new Set(teams.map((t) => t.areaId));
    const hidden = areas.filter((a) => a.visibility === 'team' && (pm.role === 'guest' || !inTeam.has(a.id)));
    if (hidden.length) reasons.push({ kind: 'hidden', text: forLead ? `Nicht sichtbar: ${hidden.map((a) => `„${a.name}“`).join(', ')} (nur fürs Team).` : 'Bereiche „nur fürs Team“ ohne dich bleiben verborgen.' });
  }
  // Fachrollen aus Vorlagen (Person oder Team, ADR 0103): genannt, aber ohne Rechtewirkung
  const roles = project?.settings?.roles ?? [];
  const teamIds = roles.map((r) => r.teamId).filter((x): x is string => !!x);
  const teamRows = teamIds.length ? await db.select({ id: schema.team.id, name: schema.team.name, memberIds: schema.team.memberIds }).from(schema.team).where(inArray(schema.team.id, teamIds)) : [];
  for (const r of roles) {
    const team = r.teamId ? teamRows.find((t) => t.id === r.teamId) : undefined;
    if (r.userId === userId) reasons.push({ kind: 'role', text: `Fachrolle „${r.name}“ – beschreibt Arbeit, ändert keine Rechte.` });
    else if (team?.memberIds.includes(userId)) reasons.push({ kind: 'role', text: `Fachrolle „${r.name}“ über das Team „${team.name}“ – beschreibt Arbeit, ändert keine Rechte.` });
  }
  return { userId, name: m.name, role: pm.role, summary, reasons };
}

