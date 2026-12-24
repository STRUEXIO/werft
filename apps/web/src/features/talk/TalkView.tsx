import { ContentAreaDrag, useContentDrag } from '../areas/ContentAreaDrag.js';
import { ContentAreaMenuItem, ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import { useBusinessAreaItems } from '../areas/businessAreaActions.js';
import { QuoteBlock, ReplyToggle, replyValue, SelectionTaskButton, suggestFrom, useReplyDefault, useSelectionIn } from '../project/fromComment.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { touchRecent } from '../../platform/recent.js';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Bell, BellOff, Check, CheckCircle2, ListTodo, MessageCircle, MessagesSquare, MoreHorizontal, Pin, Plus, RotateCcw, SmilePlus } from 'lucide-react';
import { REACTIONS } from '@werft/domain';
import type { AreaDto, ChatMessageDto, PostDto, ProjectMemberDto, ProjectSnapshotDto, ReactionDto, TalkLevel, TopicDto, TopicListItemDto, TopicResultDto } from '@werft/contracts';
import { formatWhen, locale, t, type MessageKey } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { useRights } from '../../platform/rights.js';
import { applyMessageOverlays, applyTopicDetailOverlays, applyTopicOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { TalkComposer, TalkBody } from './TalkComposer.js';
import { BotEntry, KiThinking } from './TalkBot.js';
import { KI_MEMBER, waitingForKiIn } from '../ai/kiMention.js';
import { existingTalkDraft, talkPayload } from './talkDrafts.js';
import { useDraftText } from '../../platform/drafts.js';
import { useChat, useMe, useTalkState, useTopic, useTopics } from '../../platform/queries.js';
import { talkViewing, viewChat } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Popover } from '../../ui/Popover.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section, ToolHeader, ViewSwitch } from '../../ui/Tool.js';
import { usePaletteActions } from '../palette/CommandPalette.js';
import { MentionArea, RichText, toBody, toEditable } from '../project/Collab.js';
import { areaMatcher, areaPicker, newAreaId, areaBase, type AreaFilter } from '../areas/areaActions.js';
import { AreaTag } from '../areas/AreaBar.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { Avatar } from '../project/Pickers.js';
import { AvatarStack, CardSwitch, useViewMode, type ViewMode } from '../../ui/ViewSwitch.js';
import {
  addPost,
  createTopic,
  deleteMessage,
  deletePost,
  deleteTopic,
  editMessage,
  editPost,
  editTopic,
  markChatRead,
  markTopicRead,
  react,
  resolveTopic,
  sendMessage,
  setDecisionNeeded,
  setTopicResult,
  clearTopicResult,
  setLevel,
  suggestTitle,
  toTask,
  type TalkKind,
} from './talkActions.js';
import { nameOr } from '../../platform/names.js';
import { touchOnly } from '../../platform/pointer.js';
import { setItemPinned, usePinned } from '../project/pins.js';
import { Linked, LinkedHere } from '../project/Linked.js';
import { DecisionPanel } from './Decisions.js';
import { requests } from '../hints/hints.js';

export type TalkMode = 'themen' | 'chat';

/**
 * Gespräche (Paket P13, Bedienvertrag „Gespräche“): Themen (Beitrag + Antworten, erledigt markieren) und Projektchat
 * (kurz, live). Beiträge sind autorengebunden (ADR 0015). Benachrichtigungen je Projekt: alles / nur Erwähnungen /
 * stumm. Aus jeder Nachricht lässt sich eine Aufgabe machen.
 */
export function TalkView({
  snapshot,
  areas = NO_AREAS,
  areaFilter = 'alle',
  meId,
  mode,
  topicId,
  messageId,
  startNew,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  /** Bereiche (P14): Themen des gewählten Bereichs; der Chat gilt fürs ganze Projekt */
  areas?: AreaDto[];
  areaFilter?: AreaFilter;
  meId: string;
  mode: TalkMode;
  topicId?: string;
  messageId?: string;
  /** Audit F07: direkt mit einem neuen Thema beginnen (Erstellen auf der Startseite) */
  startNew?: boolean;
  onOpenTask: (id: string) => void;
}) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  const state = useTalkState(projectId);
  const navigate = useNavigate();
  const go = (m: TalkMode, thema?: string) => void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { ...(m === 'chat' ? { ansicht: 'chat' as const } : {}), ...(thema ? { thema } : {}) } });
  const [newTopic, setNewTopic] = useState(!!startNew);
  // ADR 0250: Themen als Zeilen oder Karten, gemerkt je Person
  const [view, setView] = useViewMode('talk');

  usePaletteActions('talk', [
    { id: 'talk-new-topic', label: t('talk.newTopic'), keywords: 'diskussion thema frage', icon: <Plus className="size-4" />, run: () => (go('themen'), setNewTopic(true)) },
    { id: 'talk-chat', label: t('talk.chat'), keywords: 'chat nachricht', icon: <MessageCircle className="size-4" />, run: () => go('chat') },
  ]);

  const s = state.data;
  return (
    <div className="min-w-0">
      <ToolHeader
        data-talk-header=""
        views={
          <ViewSwitch
            semantics="nav"
            label={t('talk.nav')}
            value={mode}
            onChange={(m) => go(m)}
            items={[
              { id: 'themen' as TalkMode, label: t('talk.topics'), icon: <MessagesSquare className="size-4" aria-hidden />, badge: s?.topicsUnread ?? 0, badgeLabel: t('talk.unread', { n: s?.topicsUnread ?? 0 }), href: `/p/${projectId}/gespraeche` },
              // Der Projektchat gehört zu „Allgemein“ – Gäste mit Bereichsfreigabe sehen ihn nicht (P15)
              ...(!rights.guest || snapshot.project.guest?.wholeProject ? [{ id: 'chat' as TalkMode, label: t('talk.chat'), icon: <MessageCircle className="size-4" aria-hidden />, badge: s?.chatUnread ?? 0, badgeLabel: t('talk.unread', { n: s?.chatUnread ?? 0 }), href: `/p/${projectId}/gespraeche?ansicht=chat` }] : []),
            ]}
          />
        }
        secondary={
          <>
            {mode === 'themen' && !topicId && <CardSwitch mode={view} onChange={setView} />}
            <LevelMenu projectId={projectId} level={s?.level ?? 'all'} />
          </>
        }
        primary={
          mode === 'themen' && !topicId && !newTopic && rights.comment ? (
            <Button variant="primary" onClick={() => setNewTopic(true)} data-talk-new="">
              <Plus className="size-4" aria-hidden /> {t('talk.newTopic')}
            </Button>
          ) : undefined
        }
      />
      {mode === 'chat' && (!rights.guest || snapshot.project.guest?.wholeProject) ? (
        <Chat snapshot={snapshot} meId={meId} messageId={messageId} onOpenTask={onOpenTask} />
      ) : topicId ? (
        <TopicView key={topicId} snapshot={snapshot} areas={areas} meId={meId} topicId={topicId} onBack={() => go('themen')} onOpenTask={onOpenTask} />
      ) : (
        <TopicList view={view} snapshot={snapshot} areas={areas} areaFilter={areaFilter} meId={meId} creating={newTopic} onCreating={setNewTopic} onOpen={(id) => go('themen', id)} />
      )}
    </div>
  );
}

function LevelMenu({ projectId, level }: { projectId: string; level: TalkLevel }) {
  const icon = level === 'mute' ? <BellOff className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />;
  return (
    <Menu label={t('talk.levelLabel', { level: t(`talk.level.${level}` as MessageKey) })} trigger={icon}>
      {(['all', 'mentions', 'mute'] as const).map((l) => (
        <MenuItem key={l} onSelect={() => setLevel(projectId, l)}>
          <span className="flex w-5 justify-center">{level === l && <Check className="size-4" aria-hidden />}</span>
          <span>
            <span className="block">{t(`talk.level.${l}` as MessageKey)}</span>
            <span className="block text-xs text-zinc-500">{t(`talk.level.${l}.hint` as MessageKey)}</span>
          </span>
        </MenuItem>
      ))}
    </Menu>
  );
}

/* ---------- Themen ---------- */

function TopicList({
  view,
  snapshot,
  areas,
  areaFilter,
  meId,
  creating,
  onCreating,
  onOpen,
}: {
  view: ViewMode;
  snapshot: ProjectSnapshotDto;
  areas: AreaDto[];
  areaFilter: AreaFilter;
  meId: string;
  creating: boolean;
  onCreating: (on: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  const pending = useOutboxEntries(outbox, projectId);
  const open = useTopics(projectId, 'open');
  const [showDone, setShowDone] = useState(false);
  const done = useTopics(projectId, 'resolved');
  const match = useMemo(() => areaMatcher(areas, areaFilter), [areas, areaFilter]);
  const movedOpen = useBusinessAreaItems(projectId,'topic',applyTopicOverlays(open.data?.items ?? [], pending, 'open'));
  const items = useMemo(() => movedOpen.filter(x=>match(x.areaId)),[movedOpen,match]);
  const movedDone = useBusinessAreaItems(projectId,'topic',applyTopicOverlays(done.data?.items ?? [], pending, 'resolved'));
  const doneItems = useMemo(() => movedDone.filter(x=>match(x.areaId)),[movedDone,match]);
  const names = useNames(snapshot.members);

  if (open.isError && !open.data) return <Notice kind="error">{t('error.generic')}</Notice>;
  if (!open.data) return <ViewSkeleton kind="list" />;
  return (
    <ContentAreaDrag><div className="space-y-4">
      {creating && <NewTopic members={snapshot.members} areaId={newAreaId(areaFilter)} onDone={(id) => (onCreating(false), id && onOpen(id))} projectId={projectId} meId={meId} />}
      {!items.length && !creating && (
        <EmptyState data-talk-empty="">
          <span className="block font-medium text-zinc-900 dark:text-zinc-100">{t('talk.emptyTitle')}</span>
          <span className="mt-1 block">{t('talk.emptyHint')}</span>
        </EmptyState>
      )}
      {view === 'karten' ? (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" hidden={!items.length} data-topic-cards="">
          {items.map((x) => (
            <TopicCard key={x.id} x={x} members={snapshot.members} names={names} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900" hidden={!items.length}>
          {items.map((x) => (
            <TopicRow key={x.id} x={x} names={names} onOpen={onOpen} areaTag={areaFilter === 'alle' ? <AreaTag areas={areas} areaId={x.areaId} /> : null} />
          ))}
        </ul>
      )}
      {doneItems.length > 0 && (
        <div>
          <Button variant="ghost" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
            <CheckCircle2 className="size-4" aria-hidden /> {showDone ? t('talk.hideResolved') : t('talk.showResolved', { n: doneItems.length })}
          </Button>
          {showDone && (
            <ul className="mt-2 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white opacity-80 dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
              {doneItems.map((x) => (
                <TopicRow key={x.id} x={x} names={names} onOpen={onOpen} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div></ContentAreaDrag>
  );
}

/** ADR 0250: Thema als Karte – wer mitredet, neue Antworten für mich, Vorschau der jüngsten Antwort */
function TopicCard({ x, members, names, onOpen }: { x: TopicDto & Partial<Pick<TopicListItemDto, 'unread' | 'participants' | 'newReplies' | 'lastPreview'>>; members: ProjectMemberDto[]; names: Map<string, string>; onOpen: (id: string) => void }) {
  const drag = useContentDrag({kind:'topic',projectId:x.projectId,item:x});
  const people = (x.participants ?? (x.authorId ? [x.authorId] : [])).map((id) => ({ id, name: nameOr(names, id), src: members.find((m) => m.userId === id)?.image ?? null }));
  const fresh = x.newReplies ?? 0;
  return (
    <li ref={drag.setNodeRef} onDragStart={e=>e.preventDefault()} style={{opacity:drag.isDragging?0.4:undefined}} className="relative" data-content-drag={x.id}>
      <button {...drag.listeners} type="button" onClick={() => onOpen(x.id)} className={`group flex h-full w-full flex-col gap-2 rounded-2xl border bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none dark:bg-zinc-950 ${x.unread ? 'border-[var(--color-accent)]/50' : 'border-zinc-200 dark:border-zinc-800'} ${x.version === 0 ? 'opacity-60' : ''}`} data-topic-id={x.id} data-topic-card="">
        <span className="flex items-start gap-2">
          <MessagesSquare className="mt-0.5 size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
          <span className={`line-clamp-2 min-w-0 flex-1 break-words group-hover:underline ${x.unread ? 'font-semibold' : 'font-medium'}`}>{x.title}</span>
          {(fresh > 0 || x.unread) && (
            <span className="shrink-0 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[11px] font-medium text-on-accent" data-topic-unread="">
              {fresh > 0 ? t('talk.newReplies', { n: fresh }) : t('talk.new')}
            </span>
          )}
        </span>
        <span className="line-clamp-3 block text-sm text-zinc-600 dark:text-zinc-400" data-topic-preview="">
          {x.lastPreview ?? (x.body.replace(/<@[A-Za-z0-9_-]+>/g, '@').trim() || t('talk.noReplyYet'))}
        </span>
        {(x.decision || x.decisionNeeded) && (
          <span className={`self-start rounded-md px-2 py-0.5 text-xs font-medium ${x.decision ? 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' : 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100'}`}>
            {x.decision ? t('decision.done') : t('decision.open')}
          </span>
        )}
        <span className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-zinc-500">
          <AvatarStack people={people} />
          <span className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1">
              <MessageCircle className="size-3.5" aria-hidden /> {x.replyCount}
            </span>
            <span>{formatWhen(x.lastActivityAt)}</span>
          </span>
        </span>
        <AreaOriginChip areaId={x.areaId} static className="max-w-40" />
      </button>
      <ContentInlineMenu className="absolute bottom-2 right-2" content={{kind:'topic',projectId:x.projectId,item:x}} />
    </li>
  );
}

function TopicRow({ x, names, onOpen, areaTag }: { x: TopicDto & { unread?: boolean }; names: Map<string, string>; onOpen: (id: string) => void; areaTag?: ReactNode }) {
  const drag = useContentDrag({kind:'topic',projectId:x.projectId,item:x});
  return (
    <li ref={drag.setNodeRef} onDragStart={e=>e.preventDefault()} style={{opacity:drag.isDragging?0.4:undefined}} data-content-drag={x.id} className="flex min-w-0 items-start hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
      <button {...drag.listeners} type="button" onClick={() => onOpen(x.id)} className="flex w-full min-w-0 flex-1 items-start gap-3 px-3 py-3 text-left" data-topic-id={x.id}>
        <span className={`mt-2 size-2 shrink-0 rounded-full ${x.unread ? 'bg-[var(--color-accent)]' : 'bg-transparent'}`} aria-hidden />
        {areaTag && <span className="order-last">{areaTag}</span>}
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${x.unread ? 'font-semibold' : 'font-medium'} ${x.version === 0 ? 'opacity-60' : ''}`}>
            {x.unread && (
              <span className="mr-2 rounded-full bg-[var(--color-accent)] px-2 text-xs font-medium text-on-accent" data-topic-unread="">
                {t('talk.new')}
              </span>
            )}
            {x.title}
          </span>
          <span className="block truncate text-xs text-zinc-500">
            {nameOr(names, x.authorId)} · {t('talk.replies', { n: x.replyCount })} · {formatWhen(x.lastActivityAt)}
            {x.resolvedAt && !x.decision && ` · ${t('talk.resolvedShort')}`}
          </span>
          {(x.decision || x.decisionNeeded) && (
            <span className={`mt-1 inline-block rounded-md px-2 py-0.5 text-xs font-medium ${x.decision ? 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' : 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100'}`}>
              {x.decision ? t('decision.done') : t('decision.open')}
            </span>
          )}
        </span>
      </button>
      {/* ADR 0232: Herkunft aus Unterbereich, neben dem Zeilenknopf */}
      <AreaOriginChip areaId={x.areaId} className="mt-3 mr-3 max-w-40" />
      <ContentInlineMenu content={{kind:'topic',projectId:x.projectId,item:x}} />
    </li>
  );
}

function NewTopic({ projectId, meId, members, areaId, onDone }: { projectId: string; meId: string; members: ProjectMemberDto[]; areaId: string | null; onDone: (id: string | null) => void }) {
  const [title, setTitle] = useDraftText(`talk:${projectId}:new:title`);
  const [body, setBody] = useDraftText(`talk:${projectId}:new:body`);
  const [decide, setDecide] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = () => {
    const ti = title.trim();
    const payload = talkPayload(body, members);
    if (busy || !ti || (!payload.body && !payload.attachments.length)) return;
    const id = createTopic(projectId, meId, ti.slice(0, 200), payload.body, areaId, decide, payload);
    setTitle('');
    setBody('');
    onDone(id);
  };
  return (
    <div
      className="space-y-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900"

    >
      <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t('talk.topicTitle')} aria-label={t('talk.topicTitle')} />
      <TalkComposer projectId={projectId} draftId={`topic-new:${projectId}`} value={body} onChange={setBody} members={members} label={t('talk.topicBody')} onSubmit={submit} onBusy={setBusy} />
      {/* Audit 0.36 F09: Entscheidungen von Anfang an als solche führen */}
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" checked={decide} onChange={(e) => setDecide(e.target.checked)} className="size-4 accent-[var(--color-accent)]" /> {t('decision.needed')}
      </label>
      <div className="flex items-center gap-2">
        <Button type="button" onClick={submit} variant="primary" disabled={busy || !title.trim() || !body.trim()}>
          {t('talk.publish')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone(null)}>
          {t('common.cancel')}
        </Button>
        <span className="ml-auto hidden text-xs text-zinc-500 sm:inline">{t('talk.publishHint')}</span>
      </div>
    </div>
  );
}

function TopicView({
  snapshot,
  areas,
  meId,
  topicId,
  onBack,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  areas: AreaDto[];
  meId: string;
  topicId: string;
  onBack: () => void;
  onOpenTask: (id: string) => void;
}) {
  const rights = useRights();
  const isPinned = usePinned(snapshot.project.id, !rights.guest && snapshot.project.tools.includes('overview'));
  const projectId = snapshot.project.id;
  const q = useTopic(projectId, topicId);
  // AF14: geöffnetes Thema für „Weiterarbeiten“ merken
  const topicLoaded = !!q.data;
  useEffect(() => {
    if (topicLoaded) touchRecent('topic', topicId);
  }, [topicLoaded, topicId]);
  const pending = useOutboxEntries(outbox, projectId);
  const names = useNames(snapshot.members);
  const isLead = snapshot.project.role === 'lead';
  const kiOn = !!useMe().data?.assistantTalk;
  const shown = useMemo(() => [...snapshot.members, KI_MEMBER], [snapshot.members]);
  // Überlagerungen auch für ein eben (noch nicht gesendet) angelegtes Thema
  const local = useMemo(() => {
    for (const e of pending) if (e.overlay?.type === 'talkTopic' && e.overlay.topic.id === topicId) return e.overlay.topic;
    return null;
  }, [pending, topicId]);
  const dBase = useMemo(() => {
    const base = q.data ?? (local ? { topic: local, decisions: [], results: [], posts: [] as PostDto[], readAt: null } : null);
    return base ? applyTopicDetailOverlays(base, pending) : null;
  }, [q.data, local, pending]);
  const movedTopic = useBusinessAreaItems(projectId,'topic',dBase ? [dBase.topic] : []);
  const d = dBase ? {...dBase,topic:movedTopic[0]!} : null;
  const [reply, setReply] = useDraftText(`talk:${topicId}:reply`);
  const [replyBusy, setReplyBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [taskFor, setTaskFor] = useState<{ kind: TalkKind; id: string; body: string; quote?: string } | null>(null);
  // AF09: Vorschlag „Entsteht daraus eine Aufgabe?“ angenommen → hier das Anlegen öffnen
  const topicForTask = d?.topic.version ? d.topic : null;
  useEffect(() => {
    const take = () => {
      if (!topicForTask || requests.topicTask !== topicForTask.id) return;
      requests.topicTask = null;
      if (!topicForTask.taskId) setTaskFor({ kind: 'topic', id: topicForTask.id, body: `${topicForTask.title}\n${topicForTask.body}` });
    };
    take();
    window.addEventListener('werft:hint-request', take);
    return () => window.removeEventListener('werft:hint-request', take);
  }, [topicForTask]);
  // Bei mir offen: Neues gilt als gelesen
  const readAt = useRef<string | null | undefined>(undefined);
  if (readAt.current === undefined && q.data) readAt.current = q.data.readAt;
  useEffect(() => {
    talkViewing.topic = topicId;
    return () => {
      talkViewing.topic = null;
    };
  }, [topicId]);
  const postCount = d?.posts.length ?? 0;
  useEffect(() => {
    if (q.data) markTopicRead(projectId, topicId);
  }, [projectId, topicId, postCount, !!q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isError && !d) return <Notice kind="error">{t('talk.topicGone')}</Notice>;
  if (!d) return <ViewSkeleton kind="list" />;
  const tp = d.topic;
  const canEdit = tp.authorId === meId || isLead;
  // AF24: Ergebnis festhalten dürfen Projektleitung und wer das Thema angelegt hat – keine Gäste (Server prüft ebenso)
  const canResult = canEdit && !rights.guest && tp.version > 0;
  const firstNew = d.posts.find((p) => readAt.current && p.createdAt > readAt.current && p.authorId !== meId)?.id;
  const send = () => {
    const payload = talkPayload(reply, snapshot.members);
    if (replyBusy || (!payload.body && !payload.attachments.length)) return;
    setReply('');
    addPost(projectId, topicId, meId, payload.body, payload);
  };

  return (
    <article className="space-y-6" data-topic-view="">
      <button type="button" onClick={onBack} className="-ml-2 flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
        <ArrowLeft className="size-4" aria-hidden /> {t('talk.allTopics')}
      </button>
      {tp.resolvedAt && !tp.decision && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950/40 dark:text-green-200">
          <CheckCircle2 className="size-4" aria-hidden />
          <span className="flex-1">{t('talk.resolvedBy', { name: nameOr(names, tp.resolvedBy) })}</span>
          <Button variant="ghost" onClick={() => resolveTopic(tp, meId, false)}>
            <RotateCcw className="size-4" aria-hidden /> {t('talk.reopen')}
          </Button>
        </div>
      )}
      {editing ? (
        <EditTopic tp={tp} members={snapshot.members} onDone={() => setEditing(false)} />
      ) : (
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-semibold break-words">{tp.title}</h2>
              <AreaPath areaId={tp.areaId} className="mt-1" />
            </div>
            <Menu label={t('talk.topicMenu')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
              <JournalCapture menu source={{ projectId: tp.projectId, kind: 'topic', id: tp.id, title: tp.title, areaId: tp.areaId }} />
              {canEdit && rights.comment && <MenuItem onSelect={() => setEditing(true)}>{t('comment.edit')}</MenuItem>}
              {!tp.resolvedAt && rights.comment && <MenuItem onSelect={() => resolveTopic(tp, meId, true)}>{t('talk.resolve')}</MenuItem>}
              {!tp.decisionNeeded && !tp.decision && tp.version > 0 && rights.comment && <MenuItem onSelect={() => setDecisionNeeded(tp, true)}>{t('decision.mark')}</MenuItem>}
              <ContentAreaMenuItem content={{kind:'topic',projectId:tp.projectId,item:tp}} />
              {!tp.taskId && tp.version > 0 && rights.edit && <MenuItem onSelect={() => setTimeout(() => setTaskFor({ kind: 'topic', id: tp.id, body: `${tp.title}\n${tp.body}` }), 0)}>{t('talk.toTask')}</MenuItem>}
              {tp.version > 0 && (snapshot.project.tools.includes('overview') && !rights.guest && (
              <MenuItem onSelect={() => setItemPinned(tp.projectId, 'topic', tp.id, tp.title, !isPinned('topic', tp.id))}>
                <Pin className="size-4" aria-hidden /> {isPinned('topic', tp.id) ? t('pin.off') : t('pin.on')}
              </MenuItem>
            ))}
              {canEdit && tp.version > 0 && rights.remove && (
                <>
                  <MenuSeparator />
                  <MenuItem danger onSelect={() => (deleteTopic(tp), onBack())}>
                    {t('talk.deleteTopic')}
                  </MenuItem>
                </>
              )}
            </Menu>
          </div>
          <Byline name={nameOr(names, tp.authorId)} image={snapshot.members.find(m => m.userId === tp.authorId)?.image} at={tp.createdAt} edited={!!tp.editedAt} pending={tp.version === 0} />
          <div className="talk-body mt-3 text-sm">
            <TalkBody x={tp} members={snapshot.members} groupFiles />
          </div>
          <Footer kind="topic" x={tp} meId={meId} names={names} onOpenTask={onOpenTask} />
          {/* Audit F10: Verknüpfungen des Themas (Entscheidung ↔ Umsetzung) */}
          {tp.version > 0 && (
            <div className="mt-3 border-t border-zinc-100 pt-3 dark:border-zinc-800">
              <Linked projectId={tp.projectId} self={{ kind: 'topic', id: tp.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
            </div>
          )}
        </div>
      )}
      <ResultPanel tp={tp} results={d.results ?? []} names={names} members={snapshot.members} canResult={canResult} />
      <DecisionPanel snapshot={snapshot} tp={tp} decisions={d.decisions ?? []} names={names} onOpenTask={onOpenTask} />
      <Section title={t('talk.repliesLabel')} count={d.posts.length} data-topic-posts="">
      <ol className="space-y-3" aria-label={t('talk.repliesLabel')}>
        {d.posts.map((p) => (
          <li key={p.id}>
            {p.id === firstNew && (
              <div className="mb-3 flex items-center gap-2 text-xs font-medium text-[var(--color-accent-text)]" role="separator">
                <span className="h-px flex-1 bg-[var(--color-accent)]" /> {t('talk.newSince')} <span className="h-px flex-1 bg-[var(--color-accent)]" />
              </div>
            )}
            {p.bot ? <BotEntry kind="post" x={p} members={shown} names={names} askedBy={nameOr(names, p.askedBy ?? null)} canDelete={(p.askedBy === meId || isLead) && rights.comment} canApply={rights.edit && !rights.guest} /> : <Entry
              kind="post"
              x={p}
              topicId={topicId}
              members={shown}
              names={names}
              meId={meId}
              isLead={isLead}
              onTask={(quote?: string) => setTaskFor({ kind: 'post', id: p.id, body: p.body, quote })}
              onOpenTask={onOpenTask}
              isResult={!!tp.result && tp.result.postId === p.id}
              onResult={canResult && p.version > 0 ? () => setTopicResult(tp, { postId: p.id }) : undefined}
            />}
          </li>
        ))}
      </ol>
      {waitingForKiIn(d.posts) && <KiThinking />}
      {rights.comment && <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800" data-topic-reply="">
        <TalkComposer projectId={projectId} draftId={`reply:${topicId}`} value={reply} onChange={setReply} members={kiOn ? shown : snapshot.members} label={t('talk.reply')} onSubmit={send} onBusy={setReplyBusy} />
        <div className="flex items-center gap-2">
          <span className="flex-1 text-xs text-zinc-500">{tp.resolvedAt ? t('talk.replyReopens') : touchOnly() ? t('comment.sendHintTouch') : t('comment.sendHint')}</span>
          <Button variant="primary" onClick={send} disabled={replyBusy || !reply.trim()}>
            {t('talk.answer')}
          </Button>
        </div>
      </div>}
      </Section>
      {taskFor && <ToTaskSheet snapshot={snapshot} target={taskFor} onClose={() => setTaskFor(null)} />}
    </article>
  );
}

function EditTopic({ tp, members, onDone }: { tp: TopicDto; members: ProjectMemberDto[]; onDone: () => void }) {
  const [title, setTitle] = useState(tp.title);
  const [body, setBody] = useDraftText(`talk:edit:${tp.id}`, existingTalkDraft(tp, true));
  const [busy, setBusy] = useState(false);
  const save = () => {
    const payload = talkPayload(body, members), ti = title.trim();
    if (busy || !ti || (!payload.body && !payload.attachments.length)) return;
    editTopic(tp, { title: ti, ...payload });
    setBody('');
    onDone();
  };
  return (
    <div className="space-y-2 rounded-xl border border-[var(--color-accent)] bg-white p-3 dark:bg-zinc-900">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label={t('talk.topicTitle')} />
      <TalkComposer projectId={tp.projectId} draftId={tp.id} value={body} onChange={setBody} members={members} label={t('talk.topicBody')} onSubmit={save} onBusy={setBusy} />
      <div className="flex gap-2">
        <Button variant="primary" onClick={save}>
          {t('comment.save')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Briefing AF24: Ergebnis am Themenanfang – klar unterscheidbar von Antworten, mit Urheber, Zeitpunkt und Weg zur
 * ursprünglichen Antwort. Bearbeitet oder gelöscht wurde die Antwort danach? Das steht dabei (gespeichert ist der Stand
 * beim Festhalten). Ändern und Zurücknehmen bleiben im Verlauf nachvollziehbar.
 */
function ResultPanel({ tp, results, names, members, canResult }: { tp: TopicDto; results: TopicResultDto[]; names: Map<string, string>; members: ProjectMemberDto[]; canResult: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const r = tp.result;
  const history = results.filter((x, i) => !(i === 0 && !x.cleared && r));
  const start = () => {
    setText(r && !r.postId ? toEditable(r.text, members) : '');
    setEditing(true);
  };
  const save = () => {
    const b = toBody(text.trim(), members);
    if (b) setTopicResult(tp, { text: b });
    setEditing(false);
  };
  if (!r && !canResult && !history.length) return null;
  return (
    <section aria-label={t('result.title')} data-topic-result="" className={r ? 'rounded-xl border-2 border-emerald-300 bg-emerald-50/60 p-4 dark:border-emerald-800 dark:bg-emerald-950/30' : ''}>
      {r && !editing && (
        <>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="size-4" aria-hidden /> {t('result.title')}
          </h3>
          <div className="talk-body mt-2 text-sm">
            <RichText body={r.text} members={members} />
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-zinc-600 dark:text-zinc-400">
            <span>{t('result.by', { name: nameOr(names, r.setBy), when: formatWhen(r.setAt) })}</span>
            {r.postId && !r.postGone && (
              <button
                type="button"
                onClick={() => {
                  const el = document.getElementById(`talk-${r.postId}`);
                  el?.scrollIntoView({ block: 'center' });
                  el?.focus?.();
                }}
                className="min-h-8 rounded px-1 font-medium text-[var(--color-accent-text)] hover:underline"
              >
                {t('result.toPost')}
              </button>
            )}
          </p>
          {(r.postEdited || r.postGone) && <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">{r.postGone ? t('result.postGone') : t('result.postEdited')}</p>}
          <p className="mt-1 text-xs text-zinc-500">{t('result.notApproval')}</p>
          {canResult && (
            <div className="mt-2 flex gap-2">
              <Button variant="ghost" onClick={start}>
                {t('result.change')}
              </Button>
              <Button variant="ghost" onClick={() => clearTopicResult(tp)}>
                {t('result.clear')}
              </Button>
            </div>
          )}
        </>
      )}
      {!r && !editing && canResult && (
        <Button variant="ghost" onClick={start}>
          <CheckCircle2 className="size-4" aria-hidden /> {t('result.add')}
        </Button>
      )}
      {editing && (
        <div className="space-y-2">
          <MentionArea value={text} onChange={setText} members={members} label={t('result.textLabel')} placeholder={t('result.placeholder')} rows={3} autoFocus onSubmit={save} onEscape={() => setEditing(false)} />
          <div className="flex gap-2">
            <Button variant="primary" onClick={save} disabled={!text.trim()}>
              {t('result.save')}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
          </div>
          <p className="text-xs text-zinc-500">{t('result.hint')}</p>
        </div>
      )}
      {history.length > 0 && (
        <details className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
          <summary className="cursor-pointer">{t('result.history', { n: history.length })}</summary>
          <ul className="mt-1 space-y-1">
            {history.map((h, i) => (
              <li key={i}>
                {h.cleared ? t('result.historyCleared', { name: nameOr(names, h.setBy), when: formatWhen(h.setAt) }) : t('result.historySet', { name: nameOr(names, h.setBy), when: formatWhen(h.setAt) })}
                {!h.cleared && <span className="block truncate text-zinc-500">„{toEditable(h.text, members).slice(0, 160)}“</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/* ---------- Gemeinsame Bausteine ---------- */

function useNames(members: ProjectMemberDto[]) {
  return useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);
}

function Byline({ name, image, at, edited, pending }: { name: string; image?: string | null; at: string; edited: boolean; pending: boolean }) {
  return (
    <p className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
      <Avatar name={name} image={image} />
      <span className="font-medium text-zinc-700 dark:text-zinc-300">{name}</span>
      <span>{pending ? t('comment.pending') : formatWhen(at)}</span>
      {edited && <span>· {t('comment.edited')}</span>}
    </p>
  );
}

/** Reaktionen und Link zur daraus angelegten Aufgabe */
function Footer({
  kind,
  x,
  meId,
  names,
  onOpenTask,
}: {
  kind: TalkKind;
  x: { id: string; projectId: string; reactions: ReactionDto[]; taskId: string | null; version: number; topicId?: string };
  meId: string;
  names: Map<string, string>;
  onOpenTask: (id: string) => void;
}) {
  if (x.version === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1">
      {x.reactions.map((r) => {
        const mine = r.userIds.includes(meId);
        return (
          <button
            key={r.emoji}
            type="button"
            aria-pressed={mine}
            title={t('comment.reaction', { emoji: r.emoji, names: r.userIds.map((u) => names.get(u) ?? '?').join(', ') })}
            onClick={() => react(kind, x, r.emoji, meId)}
            className={`flex min-h-8 items-center gap-1 rounded-full border px-2 text-xs ${mine ? 'border-[var(--color-accent)] bg-orange-50 dark:bg-orange-950' : 'border-zinc-200 dark:border-zinc-700'}`}
          >
            <span>{r.emoji}</span>
            <span>{r.userIds.length}</span>
          </button>
        );
      })}
      <ReactionPicker onPick={(e) => react(kind, x, e, meId)} />
      {x.taskId && (
        <button type="button" onClick={() => onOpenTask(x.taskId!)} className="ml-1 flex min-h-8 items-center gap-1 rounded-full px-2 text-xs text-[var(--color-accent-text)] hover:underline">
          <ListTodo className="size-3.5" aria-hidden /> {t('talk.openTask')}
        </button>
      )}
    </div>
  );
}

function ReactionPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('comment.react')}
      anchor={
        <button type="button" onClick={() => setOpen(true)} aria-label={t('comment.react')} className="grid size-8 place-items-center rounded-full text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <SmilePlus className="size-4" aria-hidden />
        </button>
      }
    >
      <div className="flex justify-between">
        {REACTIONS.map((e) => (
          <button
            key={e}
            type="button"
            className="grid size-10 place-items-center rounded-lg text-xl hover:bg-zinc-100 dark:hover:bg-zinc-800"
            onClick={() => {
              setOpen(false);
              onPick(e);
            }}
          >
            {e}
          </button>
        ))}
      </div>
    </Popover>
  );
}

/** Antwort oder Chat-Nachricht mit Menü (bearbeiten/löschen nur Autorin oder Leitung) */
function Entry({
  kind,
  x,
  topicId,
  members,
  names,
  meId,
  isLead,
  compact,
  highlight,
  onTask,
  onOpenTask,
  isResult,
  onResult,
}: {
  kind: 'post' | 'message';
  x: PostDto | ChatMessageDto;
  topicId?: string;
  members: ProjectMemberDto[];
  names: Map<string, string>;
  meId: string;
  isLead: boolean;
  /** Chat: gleiche Person kurz hintereinander – ohne Kopf */
  compact?: boolean;
  highlight?: boolean;
  onTask: (quote?: string) => void;
  onOpenTask: (id: string) => void;
  /** Briefing AF24: diese Antwort ist das aktuelle Ergebnis */
  isResult?: boolean;
  /** Briefing AF24: als Ergebnis festhalten (nur Projektleitung/Themenautor) */
  onResult?: () => void;
}) {
  const rights = useRights();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useDraftText(`talk:edit:${x.id}`);
  const [busy, setBusy] = useState(false);
  const name = nameOr(names, x.authorId);
  const [linksOpen, setLinksOpen] = useState(false);
  const mine = x.authorId === meId;
  const pending = x.version === 0;
  const save = () => {
    const payload = talkPayload(text, members, kind === 'post');
    if (busy || (!payload.body && !payload.attachments.length)) return;
    if (kind === 'post') editPost(x as PostDto, payload.body, payload);
    else editMessage(x as ChatMessageDto, payload.body, payload);
    setText(''); setEditing(false);
  };
  const time = new Date(x.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const bodyRef = useRef<HTMLDivElement>(null);
  const selected = useSelectionIn(bodyRef);
  return (
    <div
      id={`talk-${x.id}`}
      data-result={isResult || undefined}
      className={`group flex gap-2 rounded-lg px-1 ${compact ? 'pt-0.5' : 'pt-2'} ${highlight ? 'bg-amber-50 dark:bg-amber-950/30' : ''} ${isResult ? 'ring-1 ring-emerald-300 dark:ring-emerald-800' : ''} ${pending ? 'opacity-60' : ''}`}
      aria-label={`${name}, ${formatWhen(x.createdAt)}`}
    >
      <div className="w-6 shrink-0">{!compact && <Avatar name={name} image={members.find(m => m.userId === x.authorId)?.image} />}</div>
      <div className="min-w-0 flex-1">
        {!compact && (
          <div className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{name}</span>
            <span className="shrink-0 text-xs text-zinc-500">{pending ? t('comment.pending') : kind === 'message' ? time : formatWhen(x.createdAt)}</span>
          </div>
        )}
        {editing ? (
          <div className="space-y-1">
            <TalkComposer projectId={x.projectId} draftId={x.id} rich={kind === 'post'} value={text} onChange={setText} members={members} label={t('comment.editLabel')} onSubmit={save} onBusy={setBusy} />
            <div className="flex gap-2">
              <Button variant="primary" onClick={save}>
                {t('comment.save')}
              </Button>
              <Button variant="ghost" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div ref={bodyRef} className="talk-body text-sm">
            <TalkBody x={x} members={members} />
            {x.editedAt && <span className="ml-1 text-xs text-zinc-400">({t('comment.edited')})</span>}
            {!x.taskId && rights.edit && !pending && <SelectionTaskButton text={selected} onTask={onTask} />}
          </div>
        )}
        {(x.reactions.length > 0 || x.taskId) && <Footer kind={kind} x={{ ...x, topicId }} meId={meId} names={names} onOpenTask={onOpenTask} />}
        {linksOpen && topicId && <Sheet open onClose={() => setLinksOpen(false)} title={t('link.title')}><div className="p-4"><LinkedHere projectId={x.projectId} self={{ kind: 'topic', id: topicId }} /></div></Sheet>}
      </div>
      {!pending && !editing && (
        <div className="flex shrink-0 items-start gap-0.5 opacity-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
          {x.reactions.length === 0 && rights.comment && <ReactionPicker onPick={(e) => react(kind, { ...x, topicId }, e, meId)} />}
          {/* AF24: „Als Aufgabe“ leichter auffindbar – dezent bei Hover/Fokus, am Handy sichtbar; gibt es schon eine Aufgabe, steht sie im Fuß */}
          {!x.taskId && rights.edit && (
            <button type="button" onClick={() => onTask()} aria-label={t('talk.toTaskFrom', { name })} title={t('talk.toTask')} className="grid size-8 place-items-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200">
              <ListTodo className="size-4" aria-hidden />
            </button>
          )}
          {((mine && rights.comment) || rights.edit || !!onResult || ((mine || isLead) && rights.remove)) && <Menu small label={t('comment.menu', { name })} trigger={<MoreHorizontal className="size-4 text-zinc-400" aria-hidden />}>
            {topicId && <MenuItem onSelect={() => setTimeout(() => setLinksOpen(true), 0)}>{t('talk.links')}</MenuItem>}
            {(mine || isLead) && rights.comment && (
              <MenuItem
                onSelect={() => {
                  if (!text) setText(existingTalkDraft(x, kind === 'post'));
                  setEditing(true);
                }}
              >
                {t('comment.edit')}
              </MenuItem>
            )}
            {!x.taskId && rights.edit && <MenuItem onSelect={() => setTimeout(() => onTask(), 0)}>{t('talk.toTask')}</MenuItem>}
            {onResult && !isResult && <MenuItem onSelect={onResult}>{t('result.fromPost')}</MenuItem>}
            {(mine || isLead) && rights.remove && (
              <MenuItem danger onSelect={() => (kind === 'post' ? deletePost(x as PostDto) : deleteMessage(x as ChatMessageDto))}>
                {t('comment.delete')}
              </MenuItem>
            )}
          </Menu>}
        </div>
      )}
    </div>
  );
}

/** Aufgabe aus einer Nachricht: Titel vorgeschlagen (erste Zeile), Liste wählbar, Text samt Herkunft als Beschreibung */
function ToTaskSheet({ snapshot, target, onClose }: { snapshot: ProjectSnapshotDto; target: { kind: TalkKind; id: string; body: string; quote?: string }; onClose: () => void }) {
  const [title, setTitle] = useState(() => target.quote ? suggestFrom(target.quote) : suggestTitle(toEditable(target.body, snapshot.members)));
  const lists = snapshot.lists;
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const [reply, setReply] = useState<boolean | null>(null);
  const defaults = useReplyDefault(snapshot.project.id);
  const submit = () => {
    if (!title.trim()) return;
    toTask(target.kind, snapshot.project.id, target.id, title.trim(), lists.length > 1 ? listId : undefined, { ...(target.quote ? { quote: target.quote } : {}), reply: replyValue(reply, defaults.data) });
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('talk.toTask')}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="block text-sm font-medium">
          {t('talk.taskTitle')}
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} className="mt-1" />
        </label>
        {lists.length > 1 && (
          <label className="block text-sm font-medium">
            {t('talk.taskList')}
            <Select value={listId} onChange={(e) => setListId(e.target.value)} className="mt-1 w-full">
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        {target.quote && <QuoteBlock text={target.quote} label={t('ctask.quoteMarkedShort')} />}
        <ReplyToggle projectId={snapshot.project.id} value={reply} onChange={setReply} where={target.kind === 'message' ? 'chat' : 'talk'} />
        <p className="text-xs text-zinc-500">{t('talk.taskHint')}</p>
        <Button type="submit" variant="primary" disabled={!title.trim()}>
          {t('talk.taskCreate')}
        </Button>
      </form>
    </Sheet>
  );
}

/* ---------- Chat ---------- */

const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const key = (x: Date) => x.toLocaleDateString('en-CA');
  const now = new Date();
  if (key(d) === key(now)) return t('talk.today');
  if (key(d) === key(new Date(now.getTime() - 86_400_000))) return t('talk.yesterday');
  return d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};

export function Chat({ snapshot, meId, messageId, onOpenTask, embedded = false }: { snapshot: ProjectSnapshotDto; meId: string; messageId?: string; onOpenTask: (id: string) => void; embedded?: boolean }) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  const q = useChat(projectId);
  const pending = useOutboxEntries(outbox, projectId);
  const names = useNames(snapshot.members);
  const isLead = snapshot.project.role === 'lead';
  const kiOn = !!useMe().data?.assistantTalk;
  const shown = useMemo(() => [...snapshot.members, KI_MEMBER], [snapshot.members]);
  const messages = useMemo(() => applyMessageOverlays(q.data ? [...q.data.pages].reverse().flatMap((p) => p.items) : [], pending), [q.data, pending]);
  const [text, setText] = useDraftText(`talk:${projectId}:chat`);
  const [busy, setBusy] = useState(false);
  const [taskFor, setTaskFor] = useState<{ kind: TalkKind; id: string; body: string; quote?: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const firstScroll = useRef(true);
  const prevFirst = useRef<string | undefined>(undefined);
  const prevHeight = useRef(0);

  // Bei mir offen: Neues gilt als gelesen (nur sichtbarer Tab)
  useEffect(() => {
    const owner = {};
    const on = () => viewChat(owner, document.visibilityState === 'visible' && scroller.current && !scroller.current.closest('[aria-hidden="true"], [inert]') ? projectId : null);
    on();
    const observer = new MutationObserver(on);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-hidden', 'inert'] });
    document.addEventListener('visibilitychange', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
      observer.disconnect();
      viewChat(owner, null);
    };
  }, [projectId]);
  const last = messages.at(-1);
  useEffect(() => {
    if (last && last.version > 0 && document.visibilityState === 'visible' && scroller.current && !scroller.current.closest('[aria-hidden="true"], [inert]')) markChatRead(projectId, last.createdAt);
  }, [projectId, last?.id, last?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrollen: anfangs ans Ende (oder zur gesuchten Nachricht); neue unten nur, wenn man unten war; ältere oben ohne Sprung
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !messages.length) return;
    if (firstScroll.current) {
      firstScroll.current = false;
      const target = messageId ? document.getElementById(`talk-${messageId}`) : null;
      if (target) target.scrollIntoView({ block: 'center' });
      else el.scrollTop = el.scrollHeight;
    } else if (prevFirst.current && messages[0]?.id !== prevFirst.current) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (atBottom.current || last?.authorId === meId) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = messages[0]?.id;
    prevHeight.current = el.scrollHeight;
  }, [messages, messageId, last?.authorId, meId]);

  const send = () => {
    const payload = talkPayload(text, snapshot.members, false);
    if (busy || (!payload.body && !payload.attachments.length)) return;
    setText('');
    atBottom.current = true;
    sendMessage(projectId, meId, payload.body, payload);
  };

  if (q.isError && !q.data) return <Notice kind="error">{t('error.generic')}</Notice>;
  return (
    <div className={`flex ${embedded ? 'h-full min-h-0' : 'h-[calc(100dvh-13rem)] min-h-80'} flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900`}>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        role="log"
        aria-label={t('talk.chat')}
        aria-live="polite"
      >
        {q.hasNextPage && (
          <div className="py-2 text-center">
            <Button variant="ghost" onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>
              {t('talk.older')}
            </Button>
          </div>
        )}
        {!q.data && <ViewSkeleton kind="list" />}
        {q.data && !messages.length && (
          <div className="p-8 text-center">
            <p className="font-medium">{t('talk.chatEmpty')}</p>
            <p className="mt-1 text-sm text-zinc-500">{t('talk.chatEmptyHint')}</p>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          const compact = !newDay && !!prev && prev.authorId === m.authorId && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000;
          return (
            <div key={m.id}>
              {newDay && (
                <div className="my-3 flex items-center gap-2 text-xs text-zinc-500" role="separator">
                  <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" /> {dayLabel(m.createdAt)} <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
                </div>
              )}
              {m.bot ? <BotEntry kind="message" x={m} members={shown} names={names} askedBy={nameOr(names, m.askedBy ?? null)} canDelete={(m.askedBy === meId || isLead) && rights.comment} canApply={rights.edit && !rights.guest} /> : <Entry
                kind="message"
                x={m}
                members={shown}
                names={names}
                meId={meId}
                isLead={isLead}
                compact={compact}
                highlight={m.id === messageId}
                onTask={(quote?: string) => setTaskFor({ kind: 'message', id: m.id, body: m.body, quote })}
                onOpenTask={onOpenTask}
              />}
            </div>
          );
        })}
        {waitingForKiIn(messages) && <KiThinking />}
      </div>
      {rights.comment && <div className="border-t border-zinc-200 p-2 dark:border-zinc-800">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TalkComposer projectId={projectId} draftId={`chat:${projectId}`} rich={false} value={text} onChange={setText} members={kiOn ? shown : snapshot.members} label={t('talk.messagePlaceholder')} onSubmit={send} onBusy={setBusy} />
          </div>
          <Button variant="primary" onClick={send} disabled={busy || !text.trim()}>
            {t('comment.send')}
          </Button>
        </div>
        <p className="mt-1 hidden text-xs text-zinc-500 sm:block">{t('talk.chatHint')}</p>
      </div>}
      {taskFor && <ToTaskSheet snapshot={snapshot} target={taskFor} onClose={() => setTaskFor(null)} />}
    </div>
  );
}

const NO_AREAS: AreaDto[] = [];
