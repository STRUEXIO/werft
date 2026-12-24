import { ContentGroup, contentItemClass } from '../../ui/ContentGroup.js';
import { NOTE_PATH } from '../docs/noteSide.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { BadgeCheck, Hourglass, CheckSquare, FileText, Link2, Link2Off, MessageCircle, MessagesSquare, NotebookText, Inbox, CalendarClock, Gavel, Target, ShieldAlert, Wallet, Contact, HardHat, FolderOpen } from 'lucide-react';
import type { LinkKind, LinkedItemDto, TaskDto, TaskLinkDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { upsertTask } from '../../platform/realtime.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { keys, queryClient, useLinks, useProjectSnapshot, useSearch, useTaskLinks } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { taskKey } from '../../platform/taskKeys.js';
import { toast } from '../../platform/toast.js';
import { rememberReturn, type ReturnKind } from '../../platform/returnPath.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import { FilterChip } from '../../ui/Tool.js';
import { Pencil } from 'lucide-react';

const RoleSheet = lazy(() => import('../people/Participants.js').then((m) => ({ default: m.RoleSheet })));

/**
 * Audit F10: eine gemeinsame Aktion „Verknüpfen“ für Aufgaben, Seiten, Dateien und Themen – mit sichtbaren
 * Rückverweisen auf beiden Seiten. Ein Inhalt bleibt in seinem Werkzeug; der Verweis öffnet ihn dort.
 * Datei ↔ Aufgabe läuft weiter über die Ablage (`file_link`), erscheint aber in derselben Liste.
 */
type Ref = { kind: LinkKind; id: string };
export const ICON = { approval: BadgeCheck, comment: MessageCircle, journal: NotebookText, task: CheckSquare, page: NotebookText, file: FileText, topic: MessagesSquare, post: MessagesSquare, message: MessageCircle, intake: Inbox, event: CalendarClock, decision: Gavel, goal: Target, risk: ShieldAlert, budget: Wallet, contact: Contact, shift: HardHat, folder: FolderOpen } as const;
const refKey = (r: Ref) => `${r.kind}:${r.id}`;

const reload = (pid: string) => {
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskLinks'] });
  void queryClient.invalidateQueries({ queryKey: keys.project(pid), refetchType: 'active' });
};
outbox.register('link.set', {
  done: (e) => reload(e.projectId),
  fail: (e, err) => {
    reload(e.projectId);
    toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
  },
});

export function setContentLink(projectId: string, from: Ref, to: Ref, on: boolean): Promise<void> {
  const opId = newOpId();
  const fileTask = (from.kind === 'file' && to.kind === 'task') || (from.kind === 'task' && to.kind === 'file');
  if (fileTask) {
    // Ablage: Datei ↔ Aufgabe (der Handler „file.link“ lädt die Ablage nach)
    const f = from.kind === 'file' ? from : to;
    const tk = from.kind === 'task' ? from : to;
    return outbox
      .enqueue({ opId, kind: 'file.link', projectId, method: 'PUT', url: `/api/files/${f.id}/links`, body: { opId, taskId: tk.id, on }, overlay: { type: 'link', key: [refKey(from), refKey(to)].sort().join('|'), on } })
      .then(() => reload(projectId))
      .catch(() => {});
  }
  return outbox
    .enqueue({ opId, kind: 'link.set', projectId, method: 'PUT', url: `/api/projects/${projectId}/links`, body: { opId, from, to, on }, overlay: { type: 'link', key: [refKey(from), refKey(to)].sort().join('|'), on } })
    .then(() => {})
    .catch(() => {});
}

/**
 * ADR 0243: Bezug aus einem Terminfeld lösen = Feld der Aufgabe leeren; war zusätzlich ausdrücklich verknüpft, auch das.
 */
async function clearFieldLink(projectId: string, self: Ref, x: LinkedItemDto) {
  const taskId = self.kind === 'task' ? self.id : x.id;
  try {
    if (x.linked) await setContentLink(projectId, self, x, false);
    const r = await api.patch<TaskDto>(`/api/tasks/${taskId}/fields`, { opId: newOpId(), set: { [x.fieldId!]: null } });
    upsertTask(projectId, r);
  } catch (err) {
    toast((err as Error).message, { kind: 'error' });
  } finally {
    void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'links'] });
    void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'field-usage'] });
  }
}

/**
 * Abnahme 0.58 F01: Aufgaben öffnen sich über dem aktuellen Werkzeug (Notiz, Datei, Thema bleiben dahinter – Schließen
 * führt genau dorthin zurück). Andere Inhalte wechseln das Werkzeug; vorher wird die aktuelle Stelle als Rückweg gemerkt.
 */
export function useOpen(projectId: string, from?: ReturnKind) {
  const navigate = useNavigate();
  return (x: { kind: LinkedItemDto['kind'] | TaskLinkDto['kind']; id: string; folderId?: string | null; topicId?: string | null; taskId?: string; day?: string | null }) => {
    if (x.kind === 'comment' && x.taskId) {
      void navigate({ to: '.', hash: 'kommentar-' + x.id, search: (prev: Record<string, unknown>) => ({ ...prev, aufgabe: x.taskId, aufgabenbereich: 'kommentare' }) } as never);
      return;
    }
    if (x.kind === 'task') {
      void navigate({ to: '.', hash: '', search: (prev: Record<string, unknown>) => ({ ...prev, aufgabe: x.id, aufgabenbereich: undefined }) } as never);
      return;
    }
    // ADR 0226: in einer Notiz öffnen Dateien und Termine daneben – die Notiz bleibt
    if ((x.kind === 'file' || x.kind === 'event') && NOTE_PATH.exec(location.pathname)?.[1] === projectId) {
      void navigate({ to: '.', hash: '', search: (prev: Record<string, unknown>) => ({ ...prev, aufgabe: undefined, aufgabenbereich: undefined, datei: x.kind === 'file' ? x.id : undefined, termin: x.kind === 'event' ? x.id : undefined }) } as never);
      return;
    }
    if (from) rememberReturn(projectId, from);
    if (x.kind === 'approval') void navigate({ to: '/p/$projectId/freigaben', params: { projectId }, hash: 'abnahme-' + x.id });
    else if (x.kind === 'journal') void navigate({ to: '/p/$projectId/journal', params: { projectId }, search: { eintrag: x.id } });
    else if (x.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: x.id } });
    else if (x.kind === 'file') void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.id } });
    else if (x.kind === 'intake') void navigate({ to: '/p/$projectId/eingang', params: { projectId }, search: { vorgang: x.id } });
    else if (x.kind === 'event') void navigate({ to: '/p/$projectId/termine', params: { projectId }, search: { termin: x.id } });
    else if (x.kind === 'decision') void navigate({ to: '/p/$projectId/freigaben', params: { projectId }, search: { entscheidung: x.id } });
    else if (x.kind === 'goal') void navigate({ to: '/p/$projectId/ziele', params: { projectId }, search: { ziel: x.id } });
    else if (x.kind === 'folder') void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ordner: x.id } });
    else if (x.kind === 'contact') void navigate({ to: '/p/$projectId/personen', params: { projectId }, search: { kontakt: x.id } });
    else if (x.kind === 'shift') void navigate({ to: '/p/$projectId/einsaetze', params: { projectId }, search: { einsatz: x.id, ...(x.day ? { tag: x.day } : {}) } });
    else if (x.kind === 'budget') void navigate({ to: '/p/$projectId/budget', params: { projectId }, search: { position: x.id } });
    else if (x.kind === 'risk') void navigate({ to: '/p/$projectId/ziele', params: { projectId }, search: { risiko: x.id } });
    else if (x.kind === 'message') void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { ansicht: 'chat', nachricht: x.id } });
    else void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { thema: x.topicId ?? x.id } });
  };
}

/**
 * Verknüpfte Inhalte eines Inhalts. Bei Aufgaben zusätzlich die Herkunft (Thema, Antwort, Chat) und Seiten, die die
 * Aufgabe im Text erwähnen. Ohne Verweise und ohne Recht zu verknüpfen: nichts (Regel R2).
 */
/** Verweise eines Inhalts (ohne ausgeblendete Arten, ohne gerade entfernte) – auch für „Verknüpfen“ in Hinzufügen-Zeilen */
export function useLinkedItems(projectId: string, self: Ref, tools: string[], hide: LinkKind[] = []) {
  const live = !self.id.startsWith('tmp-');
  const q = useLinks(projectId, self.kind, self.id, live);
  const origins = useTaskLinks(projectId, self.id, live && self.kind === 'task' && (tools.includes('talk') || tools.includes('docs')));
  const pending = useOutboxEntries(outbox, projectId);
  const removed = useMemo(() => {
    const out = new Set<string>();
    for (const e of pending) if (e.overlay?.type === 'link' && !e.overlay.on) out.add(e.overlay.key);
    return out;
  }, [pending]);
  const all = (q.data?.items ?? []).filter((x) => !removed.has([refKey(self), refKey(x)].sort().join('|')));
  const items = all.filter((x) => !hide.includes(x.kind));
  const explicit = new Set(all.map((x) => refKey(x)));
  // W11: Gesprächs-Anlässe stehen jetzt als „Entstanden aus“ in der Liste – nicht doppelt als Rückverweis
  const mentions = (origins.data?.items ?? []).filter((x) => !(x.kind === 'page' && explicit.has(`page:${x.id}`)) && !((x.kind === 'topic' || x.kind === 'post') && explicit.has(`topic:${x.topicId ?? x.id}`)));
  return { items, mentions, explicit };
}

/** W11: passender Zustand am Verweis – Datei: Fassung und Abnahme (mit Fassungsbezug), Aufgabe/Thema: erledigt/gelöst */
export function LinkState({ item: x }: { item: LinkedItemDto }) {
  if (x.kind === 'approval' && x.approvalState) return <span className="block text-xs text-zinc-500">{t(('reference.state.' + x.approvalState) as MessageKey)}{x.version ? ' · ' + t('link.fileVersion', { n: x.version }) : ''}</span>;
  if (x.kind === 'file' && (x.version || x.approval)) {
    const tone = x.approval?.state === 'approved' ? 'text-emerald-700 dark:text-emerald-300' : x.approval?.state === 'changes' ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300';
    return (
      <span className="block truncate text-xs text-zinc-500">
        {x.version ? t('link.fileVersion', { n: x.version }) : ''}
        {x.approval && (
          <span className={tone}>
            {x.version ? ' · ' : ''}
            {t(`link.approval.${x.approval.state}` as MessageKey)}
            {x.approval.versionNumber && x.approval.versionNumber !== x.version ? ` ${t('link.approvalFor', { n: x.approval.versionNumber })}` : ''}
          </span>
        )}
      </span>
    );
  }
  return null;
}

export function Linked({
  projectId,
  self,
  tools,
  projectKey,
  onOpenTask,
  hide = [],
  pick,
  onPickClose,
  emptyAction = true,
  separateDependencies = false,
  onDependencies,
}: {
  projectId: string;
  self: Ref;
  tools: string[];
  projectKey: string;
  onOpenTask?: (id: string) => void;
  /** Arten, die schon an anderer Stelle stehen (Aufgabe: Dateien unter „Aus der Ablage“) */
  hide?: LinkKind[];
  /** Auswahl von außen öffnen (Aufgabe: „Verknüpfen“ in der Hinzufügen-Zeile) */
  pick?: boolean;
  onPickClose?: () => void;
  /** Ohne Verweise nur ein kompaktes „Verknüpfen“ statt leerer Rubrik; `false`: gar nichts (Aktion steht woanders) */
  emptyAction?: boolean;
  separateDependencies?: boolean;
  onDependencies?: () => void;
}) {
  const rights = useRights();
  const { items, mentions, explicit } = useLinkedItems(projectId, self, tools, hide);
  const [picking, setPicking] = useState(false);
  const [roleFilter, setRoleFilter] = useState<string | null>(null);
  const [editRoles, setEditRoles] = useState<LinkedItemDto | null>(null);
  const open = useOpen(projectId, self.kind === 'comment' ? 'task' : self.kind === 'approval' ? 'approvals' : self.kind);
  const title = t(self.kind === 'comment' ? 'reference.title' : 'link.title');
  const addLabel = t(self.kind === 'comment' ? 'reference.add' : 'link.add');
  // ADR 0135: an der Person – Mitwirkung nach Rolle filterbar, gegliedert nach Art
  const asContact = self.kind === 'contact';
  const roleNames = asContact ? [...new Set(items.flatMap((x) => (x.roles ?? []).map((r) => r.role)))].sort((a, b) => a.localeCompare(b, locale)) : [];
  const shown = roleFilter ? items.filter((x) => (x.roles ?? []).some((r) => r.role === roleFilter)) : items;
  const canLink = rights.edit && !rights.guest;
  const dependencies = separateDependencies ? shown.filter(isDependencyLink) : [];
  const related = separateDependencies ? shown.filter(x => !isDependencyLink(x)) : shown;
  const picker = (picking || pick) && (
    <LinkPicker
      projectId={projectId}
      self={self}
      tools={tools}
      linked={explicit}
      onClose={() => {
        setPicking(false);
        onPickClose?.();
      }}
    />
  );
  if (!items.length && !mentions.length) {
    // Nachprüfung R3: keine leere Rubrik „Verknüpft“
    if (!canLink) return null;
    return (
      <>
        {emptyAction && (
          <button type="button" onClick={() => setPicking(true)} className="flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200">
            <Link2 className="size-4" aria-hidden /> {addLabel}
          </button>
        )}
        {picker}
      </>
    );
  }
  const row = (x: LinkedItemDto, group: boolean, i: number) => {
    const dependency = separateDependencies && isDependencyLink(x);
    const Icon = dependency && !x.done ? Hourglass : ICON[x.kind];
    const state = stateText(x);
    return (
      <li key={refKey(x)} className={`flex items-center gap-2 mb-2 ${contentItemClass} ${group && i > 0 ? 'mt-3' : ''}`} data-group-start={group ? x.kind : undefined}>
        <button
          type="button"
          data-linked={x.kind}
          data-relation={x.relation ?? undefined}
          onClick={() => (x.kind === 'task' && onOpenTask ? onOpenTask(x.id) : open(x))}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left text-sm hover:underline"
        >
          <Icon className="size-4 shrink-0 text-zinc-500" aria-label={t(`link.kind.${x.kind}` as MessageKey)} role="img" />
          {x.kind === 'task' && !!x.number && <span className="shrink-0 font-mono text-xs text-zinc-500">{taskKey(projectKey, x.number)}</span>}
          <span className="min-w-0 flex-1">
            {/* W11: Beziehung benennen, wo sie fachlich zählt */}
            {x.relation && !dependency && <span className="block text-xs text-zinc-500">{x.fieldName && (x.relation === 'field' || x.relation === 'fieldOf') ? t(`link.rel.${x.relation}`, { field: x.fieldName }) : t(`link.rel.${x.relation}` as MessageKey)}{x.viaFeedback ? ` · ${t('link.viaFeedback', { n: x.viaFeedback })}` : ''}</span>}
            <span className={`block break-words ${x.done ? 'text-zinc-500 line-through' : ''}`}>{x.title}</span>
            {x.taskTitle && <span className="block text-xs text-zinc-500">{x.taskTitle}</span>}
            {/* ADR 0241: Personenfelder der Aufgabe am Termin („Host: …“) */}
            {x.fieldValues?.map((v) => (
              <span key={v.name} className="block text-xs text-zinc-600 dark:text-zinc-400" data-linked-field={v.name}>
                <span className="text-zinc-500">{v.name}:</span> {v.value}
              </span>
            ))}
            {/* Audit 0.36 F09: von der Lieferung zur Entscheidung – deren Ergebnis gleich sichtbar */}
            {x.decision && <span className="block truncate text-xs text-green-800 dark:text-green-300">{t('decision.linked', { text: x.decision })}</span>}
            <LinkState item={x} />
            {/* ADR 0167 (W1): fachlich gültiger Zustand in Worten (nicht nur durchgestrichen) */}
            {state && <span className="block text-xs text-zinc-600 dark:text-zinc-400" data-link-state="">{state}</span>}
            {/* ADR 0135: Rolle hier und Beitrag */}
            {x.roles?.map((r) => (
              <span key={r.id} className="block text-xs text-zinc-600 dark:text-zinc-400" data-linked-role={r.role}>
                <span className="mr-1 rounded-full border border-zinc-300 px-2 font-medium dark:border-zinc-600">{r.role}</span>
                {r.contribution}
              </span>
            ))}
          </span>
        </button>
        {/* W1: passende erlaubte Bearbeitung direkt an der Zeile – Rolle und Beitrag der Person an diesem Anlass */}
        {canLink && ((asContact && x.kind !== 'contact') || (!asContact && x.kind === 'contact' && (self.kind === 'task' || self.kind === 'event'))) && (
          <button type="button" onClick={() => setEditRoles(x)} aria-label={t('roles.editOf', { name: x.title })} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" data-linked-roles-edit={x.title}>
            <Pencil className="size-4" aria-hidden />
          </button>
        )}
        {canLink && !x.fixed && (
          <button type="button" onClick={() => setContentLink(projectId, self, x, false)} aria-label={t('link.remove', { title: x.title })} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <Link2Off className="size-4" aria-hidden />
          </button>
        )}
        {/* ADR 0243: Bezug aus einem Terminfeld – Lösen leert das Feld der Aufgabe */}
        {canLink && x.fieldId && x.fieldName && (self.kind === 'task' || self.kind === 'event') && (
          <button
            type="button"
            onClick={() => void clearFieldLink(projectId, self, x)}
            aria-label={t('link.removeField', { title: x.title, field: x.fieldName })}
            title={t('link.removeField', { title: x.title, field: x.fieldName })}
            data-link-field-remove={x.fieldId}
            className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <Link2Off className="size-4" aria-hidden />
          </button>
        )}
      </li>
    );
  };
  return (
    <section aria-label={title} className={separateDependencies ? 'space-y-3' : 'space-y-1'}>
      {(!separateDependencies || related.length > 0 || mentions.length > 0) && <ContentGroup data-material-links="" title={separateDependencies ? t('detail.material.links') : title} icon={Link2} level={separateDependencies ? 4 : 3} actions={canLink && <Button variant="ghost" onClick={() => setPicking(true)}><Link2 className="size-4" aria-hidden />{addLabel}</Button>}>
      {roleNames.length > 0 && (
        <div role="group" aria-label={t('roles.filter')} className="flex flex-wrap gap-2" data-role-filter="">
          {roleNames.map((r) => (
            <FilterChip key={r} pressed={roleFilter === r} onToggle={() => setRoleFilter((v) => (v === r ? null : r))} data-role-chip={r}>
              {r}
            </FilterChip>
          ))}
        </div>
      )}
      {related.length > 0 && (asContact ? (
        <ul>{shown.map((x, i) => row(x, asContact && (i === 0 || shown[i - 1]!.kind !== x.kind), i))}</ul>
      ) : (
        <LinkGroups items={related} commentContext={self.kind === 'comment'} row={(x) => row(x, false, 1)} />
      ))}
      {mentions.length > 0 && (
        <ul aria-label={t('links.title')}>
          {mentions.map((x) => {
            const Icon = ICON[x.kind];
            return (
              <li key={`${x.kind}:${x.id}`} className={`mb-2 ${contentItemClass}`}>
                <button type="button" onClick={() => open(x)} className="flex min-h-10 w-full items-center gap-2 rounded-lg text-left text-sm hover:underline">
                  <Icon className="size-4 shrink-0 text-zinc-500" aria-hidden />
                  <span className="shrink-0 text-xs text-zinc-500">{t(`links.${x.kind}` as MessageKey)}</span>
                  <span className="min-w-0 flex-1 truncate">{x.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </ContentGroup>}
      {!!dependencies.length && <ContentGroup title={t('detail.sec.deps')} icon={Hourglass} count={dependencies.length} data-material-dependencies="" actions={canLink && onDependencies && <Button variant="ghost" onClick={onDependencies}>{t('common.edit')}</Button>}>
        {(['needs','neededBy'] as const).map(relation => { const list = dependencies.filter(x => x.relation === relation); return list.length ? <div key={relation}><h5 className="mb-2 text-xs font-medium text-zinc-500">{t(relation === 'needs' ? 'deps.waitsFor' : 'link.rel.neededBy')}</h5><ul>{list.map(x => row(x, false, 0))}</ul></div> : null; })}
      </ContentGroup>}
      {picker}
      {editRoles && (
        <Suspense fallback={null}>
          {asContact ? (
            <RoleSheet projectId={projectId} contact={{ id: self.id, name: '' }} target={{ kind: editRoles.kind as never, id: editRoles.id, title: editRoles.title }} roles={editRoles.roles ?? []} onClose={() => setEditRoles(null)} />
          ) : (
            <RoleSheet projectId={projectId} contact={{ id: editRoles.id, name: editRoles.title }} target={{ kind: self.kind as never, id: self.id }} roles={editRoles.roles ?? []} onClose={() => setEditRoles(null)} />
          )}
        </Suspense>
      )}
    </section>
  );
}

/**
 * ADR 0167 (Briefing „Zusammenhänge“ W1): dieselben vier Gruppen an jedem Inhalt – abgeleitet aus den vorhandenen
 * Fachbeziehungen, nie gespeichert. Reihenfolge = Lesereihenfolge: warum es das gibt, was es braucht, wer beteiligt ist,
 * wann und was es kostet; Rest unter „Weitere Bezüge“.
 */
export const isDependencyLink = (x: Pick<LinkedItemDto, 'kind' | 'relation'>) => x.kind === 'task' && (x.relation === 'needs' || x.relation === 'neededBy');
export type LinkGroup = 'cause' | 'needs' | 'people' | 'timeCost' | 'other';
export const LINK_GROUPS: LinkGroup[] = ['cause', 'needs', 'people', 'timeCost', 'other'];
export function linkGroup(x: Pick<LinkedItemDto, 'kind' | 'relation'>): LinkGroup {
  const r = x.relation;
  if (r === 'origin' || r === 'derived' || r === 'feedback' || r === 'handles' || r === 'next' || r === 'nextOf' || r === 'prep' || r === 'prepFor' || r === 'fieldOf') return 'cause';
  if (r === 'needs' || r === 'neededBy' || r === 'review' || r === 'material' || r === 'materialFor' || x.kind === 'file' || x.kind === 'page' || x.kind === 'folder') return 'needs';
  if (x.kind === 'contact' || x.kind === 'shift' || r === 'contact' || r === 'contactFor' || r === 'shift' || r === 'shiftFor') return 'people';
  if (x.kind === 'event' || x.kind === 'budget' || r === 'cost' || r === 'costOf' || r === 'bound' || r === 'boundTo') return 'timeCost';
  return 'other';
}

/** Fachlich gültiger Zustand in Worten – Dateien zeigen Fassung/Abnahme über `LinkState` */
function stateText(x: LinkedItemDto): string | null {
  const day = x.day ? new Date(`${x.day}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: 'numeric' }) : null;
  if (x.kind === 'task' || x.kind === 'intake') return x.done ? t('link.state.done') : null;
  if (x.kind === 'event') return x.done ? t('link.state.cancelled') : day ? t('link.state.on', { day }) : null;
  if (x.kind === 'shift') return day ? (x.done ? t('link.state.past', { day }) : t('link.state.on', { day })) : null;
  if (x.kind === 'decision') return x.done ? t('link.state.closed') : t('link.state.open');
  if (x.kind === 'topic') return x.done ? t('link.resolved') : null;
  if (x.kind === 'goal' || x.kind === 'risk') return x.done ? t('link.state.closed') : null;
  return null;
}

/** Wenige Beziehungen: kurze Liste. Mehrere Gruppen: benannte Gruppen; viele: je Gruppe begrenzt mit „n weitere“ */
const FEW = 5;
const PER_GROUP = 3;
function LinkGroups({ items, row, commentContext = false }: { items: LinkedItemDto[]; row: (x: LinkedItemDto) => ReactNode; commentContext?: boolean }) {
  const [opened, setOpened] = useState<Set<LinkGroup>>(new Set());
  const groupOf = (x: LinkedItemDto): LinkGroup => commentContext ? (['file', 'page', 'folder'].includes(x.kind) ? 'needs' : ['approval', 'decision'].includes(x.kind) ? 'cause' : 'other') : linkGroup(x);
  const groups = (commentContext ? ['needs', 'cause', 'other'] as LinkGroup[] : LINK_GROUPS).map((g) => ({ g, list: items.filter((x) => groupOf(x) === g) })).filter((x) => x.list.length > 0);
  if (groups.length === 1 && items.length <= FEW) return <ul data-link-group={groups[0]!.g}>{items.map(row)}</ul>;
  const many = items.length > 8;
  return (
    <div className="space-y-3">
      {groups.map(({ g, list }) => {
        const limited = many && !opened.has(g) && list.length > PER_GROUP;
        const shown = limited ? list.slice(0, PER_GROUP) : list;
        return (
          <div key={g} data-link-group={g}>
            <h4 className="mb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-400">{t(`${commentContext ? 'reference.group' : 'link.group'}.${g}` as MessageKey)}</h4>
            <ul>{shown.map(row)}</ul>
            {limited && (
              <button type="button" onClick={() => setOpened((s) => new Set(s).add(g))} className="min-h-11 rounded-lg px-2 text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800" data-link-more={g}>
                {t('link.more', { n: list.length - PER_GROUP })}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Suche im Projekt nach Aufgaben, Seiten, Dateien und Themen (nur zugeschaltete Werkzeuge) */
function LinkPicker({ projectId, self, tools, linked, onClose }: { projectId: string; self: Ref; tools: string[]; linked: Set<string>; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const found = useSearch(q.trim(), projectId);
  const d = found.data;
  const cands: (Ref & { title: string; detail?: string })[] = [
    ...(d?.approvals ?? []).map(x => ({ kind: 'approval' as const, id: x.id, title: x.title, detail: t(('reference.state.' + x.state) as MessageKey) + ' · ' + new Date(x.createdAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) + (x.versionNumber ? ' · ' + t('link.fileVersion', { n: x.versionNumber }) : '') })),
    ...(d?.comments ?? []).map(x => ({ kind: 'comment' as const, id: x.id, title: x.title, detail: x.taskTitle })),
    ...(d?.decisions ?? []).map(x => ({ kind: 'decision' as const, id: x.id, title: x.title })),
    ...(d?.journal ?? []).map(x => ({ kind: 'journal' as const, id: x.id, title: x.title })),
    ...(d?.events ?? []).map(x => ({ kind: 'event' as const, id: x.id, title: x.title })),
    ...(d?.contacts ?? []).map(x => ({ kind: 'contact' as const, id: x.id, title: x.title })),
    ...(d?.tasks ?? []).map((x) => ({ kind: 'task' as const, id: x.id, title: x.title, detail: x.key })),
    ...(tools.includes('docs') ? (d?.pages ?? []).map((x) => ({ kind: 'page' as const, id: x.id, title: x.title })) : []),
    ...(tools.includes('files') ? (d?.files ?? []).map((x) => ({ kind: 'file' as const, id: x.id, title: x.name })) : []),
    ...(tools.includes('talk') ? (d?.topics ?? []).map((x) => ({ kind: 'topic' as const, id: x.id, title: x.title })) : []),
  ].filter((x) => refKey(x) !== refKey(self) && !linked.has(refKey(x)) && (!kind || x.kind === kind || (kind === 'approval' && x.kind === 'decision')));
  return (
    <Sheet open onClose={onClose} title={t(self.kind === 'comment' ? 'reference.add' : 'link.pickTitle')}>
      <div className="space-y-3">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('link.search')} aria-label={t('link.search')} />
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('reference.filter')}>
          {['', 'task', 'comment', 'approval', ...(tools.includes('files') ? ['file'] : []), ...(tools.includes('docs') ? ['page'] : []), ...(tools.includes('talk') ? ['topic'] : []), 'event', ...(tools.includes('journal') ? ['journal'] : [])].map(k => <FilterChip key={k} pressed={kind === k} onToggle={() => setKind(k)}>{t(k ? ('link.kind.' + k) as MessageKey : 'reference.all')}</FilterChip>)}
        </div>
        {q.trim().length < 2 && <p className="text-sm text-zinc-500">{t('reference.searchHint')}</p>}
        {q.trim().length >= 2 && found.isFetching && <p role="status" className="text-sm text-zinc-500">{t('common.loading')}</p>}
        {found.isError && <Button variant="secondary" onClick={() => void found.refetch()}>{t('common.retry')}</Button>}
        {q.trim().length >= 2 && !found.isFetching && !found.isError && !cands.length && <p className="text-sm text-zinc-500">{t('palette.empty')}</p>}
        <ul>
          {cands.map((x) => {
            const Icon = ICON[x.kind];
            return (
              <li key={refKey(x)}>
                <button
                  type="button"
                  onClick={() => {
                    setContentLink(projectId, self, x, true);
                    toast(t('link.done', { title: x.title }));
                    onClose();
                  }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Icon className="size-4 shrink-0 text-zinc-500" aria-label={t(`link.kind.${x.kind}` as MessageKey)} role="img" />
                  <span className="min-w-0 flex-1"><span className="block break-words">{x.title}</span><span className="block break-words text-xs text-zinc-500">{t(('link.kind.' + x.kind) as MessageKey)}{x.detail ? ' · ' + x.detail : ''}</span></span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Sheet>
  );
}

/** Nur die Auswahl „Verknüpfen mit …“ (z. B. aus dem Menü einer Datei) – derselbe Weg wie unter dem Inhalt */
export function LinkSheet({ projectId, self, onClose }: { projectId: string; self: Ref; onClose: () => void }) {
  const p = useProjectSnapshot(projectId).data?.project;
  const { explicit } = useLinkedItems(projectId, self, p?.tools ?? []);
  if (!p) return null;
  return <LinkPicker projectId={projectId} self={self} tools={p.tools} linked={explicit} onClose={onClose} />;
}

/** Für Werkzeuge ohne Projektstand in den Props (Dateivorschau): Werkzeuge und Kürzel aus dem Snapshot */
export function LinkedHere({ projectId, self }: { projectId: string; self: Ref }) {
  const p = useProjectSnapshot(projectId).data?.project;
  if (!p) return null;
  return <Linked projectId={projectId} self={self} tools={p.tools} projectKey={p.key} />;
}

