import { preview } from './preview.js';
import { useEffect, useSyncExternalStore } from 'react';
import type { InfiniteData } from '@tanstack/react-query';
import {
  scopeKey,
  type ClientMessage,
  type CustomFieldDto,
  type EventDto,
  type MemberDto,
  type MeDto,
  type ProjectSnapshotDto,
  type Scope,
  type ServerMessage,
  type TaskDto,
  type TaskListDto,
  type CommentDto,
  type CommentPageDto,
  type AttachmentDto,
  type TaskStatusDto,
  type SectionDto,
  type LabelDto,
  type ChecklistItemDto,
  type FileDto,
  type PageCommentDto,
  type AreaDto,
  type ChatMessageDto,
  type ChatPageDto,
  type PostDto,
  type TalkStateDto,
  type TopicDetailDto,
  type TopicDto,
  type TopicListItemDto,
  type PageDetailDto,
  type PageDto,
  type FolderDto,
  type FolderContentDto,
  type MyDayDto,
  type MyTaskDto,
  type TaskPageDto,
  type WorkspaceDto,
} from '@werft/contracts';
import { keys, queryClient, type Snapshot } from './queries.js';
import { presence } from './presence.js';
import { withPendingProject } from './projectPending.js';
import { locale } from '../i18n/index.js';

type Status = 'connecting' | 'online' | 'offline';

/** Joint letter (P12): one meeting per open page (features/docs/collab.ts) */
export type CollabMessage = Extract<ServerMessage, { pageId: string }>;
export interface CollabChannel {
  message: (m: CollabMessage) => void;
  open: () => void;
  close: () => void;
}

interface Sub {
  scope: Scope;
  /** most recently applied seq; events up to here are ignored (no duplicate application) */
  cursor: number;
  refs: number;
  cancelRefresh?: () => void;
}

/**
 * One WebSocket connection per tab (guideline, page 8; pattern from KaBa). Streams are subscribed to the cursor
 * of their snapshot; after a termination, reconnection is made with increasing distance and random portion and
 * recharged from the last cursor. Events patch the query cache in a targeted manner instead of reloading
 * everything.
 */
export class Realtime {
  private ws: WebSocket | null = null;
  private subs = new Map<string, Sub>();
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private active = false;
  status: Status = 'connecting';
  private listeners = new Set<() => void>();
  private revokedListeners = new Set<(scope: Scope) => void>();
  private collab = new Map<string, Set<CollabChannel>>();

  /** Sign up a page’s session; if the connection is open, it will join immediately */
  attachCollab(pageId: string, ch: CollabChannel): () => void {
    const set = this.collab.get(pageId) ?? new Set<CollabChannel>();
    set.add(ch);
    this.collab.set(pageId, set);
    if (this.ws?.readyState === WebSocket.OPEN) ch.open();
    return () => {
      set.delete(ch);
      if (!set.size && this.collab.get(pageId) === set) this.collab.delete(pageId);
    };
  }

  collabCount(pageId: string): number {
    return this.collab.get(pageId)?.size ?? 0;
  }

  /** false = just no connection */
  sendCollab(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.connect();
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('online', this.wake);
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('online', this.wake);
    this.ws?.close();
    this.ws = null;
    for (const sub of this.subs.values()) sub.cancelRefresh?.();
    this.subs.clear();
  }

  /** Subscribe to current; `cursor` comes from the snapshot that was just charged */
  subscribe(scope: Scope, cursor: number): () => void {
    // P21: Preview “View as a guest” without live matching (the power would run with the right of the line)
    if (scope.type === 'project' && preview()?.projectId === scope.id) return () => {};
    const key = scopeKey(scope);
    const sub = this.subs.get(key);
    if (sub) {
      sub.refs++;
      if (cursor > sub.cursor) sub.cursor = cursor;
    } else {
      this.subs.set(key, { scope, cursor, refs: 1 });
      this.send({ type: 'subscribe', taskBatches: true, scope, after: cursor });
    }
    const owner = this.subs.get(key);
    return () => {
      const s = this.subs.get(key);
      if (!s || s !== owner) return;
      if (--s.refs <= 0) {
        s.cancelRefresh?.();
        this.subs.delete(key);
        this.send({ type: 'unsubscribe', scope });
        if (scope.type === 'project') presence.clear(scope.id);
      }
    };
  }

  /** Report presence (P9): in which project I am and which task is open; zero = nowhere */
  setPresence(projectId: string | null, taskId: string | null) {
    if (presence.mine.projectId === projectId && presence.mine.taskId === taskId) return;
    presence.mine = { projectId, taskId };
    this.send({ type: 'presence', projectId, taskId });
  }

  /** ADR 0364: Report “I’m writing” in a chat (the server throttles and checks membership) */
  chatTyping(conversationId: string) {
    this.send({ type: 'chat-typing', conversationId });
  }

  onRevoked(fn: (scope: Scope) => void): () => void {
    this.revokedListeners.add(fn);
    return () => {
      this.revokedListeners.delete(fn);
    };
  }

  subscribeStatus = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getStatus = () => this.status;

  private setStatus(s: Status) {
    if (this.status === s) return;
    this.status = s;
    this.listeners.forEach((l) => l());
  }

  private wake = () => {
    if (document.visibilityState === 'visible' && this.active && (!this.ws || this.ws.readyState > WebSocket.OPEN)) {
      clearTimeout(this.timer);
      this.attempt = 0;
      this.connect();
    }
  };

  private send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/api/ws`);
    this.ws = ws;
    this.setStatus('connecting');
    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus('online');
      void queryClient.invalidateQueries({ queryKey: ['messenger'] });
      for (const s of this.subs.values()) if (!s.cancelRefresh) this.send({ type: 'subscribe', taskBatches: true, scope: s.scope, after: s.cursor });
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ type: 'ping' }), 25_000);
      for (const set of this.collab.values()) for (const ch of set) ch.open();
    };
    ws.onmessage = (e) => {
      try {
        this.handle(JSON.parse(String(e.data)) as ServerMessage);
      } catch (err) {
        console.error('Live-Nachricht', err);
      }
    };
    ws.onclose = (e) => {
      clearInterval(this.ping);
      if (this.ws !== ws) return;
      this.ws = null;
      for (const set of this.collab.values()) for (const ch of set) ch.close();
      if (!this.active) return;
      if (e.code === 4401) {
        // Session expired: Re-checking the registration status
        void queryClient.invalidateQueries({ queryKey: keys.me });
        return;
      }
      this.setStatus('offline');
      // ADR 0283: 1012 = server process restarts (update) – reconnect soon, spread over 0.3–1.5 s, to another process
      // 1 s, 2 s, 4 s... not more than 30 s, with random portion against simultaneous reconnection
      const delay = e.code === 1012 ? 300 + Math.random() * 1200 : Math.min(30_000, 1000 * 2 ** this.attempt++) * (0.7 + Math.random() * 0.6);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  private handle(msg: ServerMessage) {
    if (msg.type.startsWith('y-') && 'pageId' in msg) {
      this.collab.get(msg.pageId)?.forEach((ch) => ch.message(msg as CollabMessage));
      return;
    }
    switch (msg.type) {
      case 'task-batch':
        for (const item of msg.items) {
          try {
            this.handle(item);
          } catch (err) {
            console.error('Live-Nachricht', err);
          }
        }
        return;
      case 'event': {
        const sub = this.subs.get(scopeKey(msg.event.scope));
        if (!sub || msg.event.seq <= sub.cursor) return;
        sub.cursor = msg.event.seq;
        applyEvent(msg.event);
        return;
      }
      case 'subscribed': {
        const sub = this.subs.get(scopeKey(msg.scope));
        if (sub && msg.lastSeq > sub.cursor) sub.cursor = msg.lastSeq;
        // Report your own presence only after subscription (the server accepts it only with reading right)
        if (msg.scope.type === 'project' && presence.mine.projectId === msg.scope.id) this.send({ type: 'presence', ...presence.mine });
        return;
      }
      case 'presence':
        presence.set(msg.projectId, msg.people);
        return;
      case 'resync': {
        resetSearch();
        const scope = msg.scope;
        const sub = this.subs.get(scopeKey(scope));
        if (!sub || sub.cancelRefresh) return;
        // Keep references across the gap. A cache patch must never stand in for a server snapshot.
        const snapshot = scope.type === 'workspace' ? keys.members(scope.id) : keys.snapshot(scope.id);
        const cache = queryClient.getQueryCache();
        sub.cancelRefresh = cache.subscribe(event => {
          if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
          if (event.query !== cache.find({ queryKey: snapshot, exact: true })) return;
          const cursor = (event.query.state.data as { cursor?: number } | undefined)?.cursor;
          if (cursor === undefined || this.subs.get(scopeKey(scope)) !== sub) return;
          sub.cancelRefresh?.();
          delete sub.cancelRefresh;
          sub.cursor = cursor;
          this.send({ type: 'subscribe', taskBatches: true, scope, after: cursor });
        });
        void queryClient.invalidateQueries({ queryKey: scope.type === 'workspace' ? keys.workspace(scope.id) : keys.project(scope.id) });
        return;
      }
      case 'revoked':
        resetSearch();
        this.subs.get(scopeKey(msg.scope))?.cancelRefresh?.();
        this.subs.delete(scopeKey(msg.scope));
        // 0.158 (ADR 0164): canceling ongoing retrievals – a late response must not return revoked data
        void queryClient.cancelQueries({ queryKey: msg.scope.type === 'workspace' ? keys.workspace(msg.scope.id) : keys.project(msg.scope.id) });
        if (msg.scope.type === 'workspace') queryClient.removeQueries({ queryKey: keys.workspace(msg.scope.id) });
        else queryClient.removeQueries({ queryKey: keys.project(msg.scope.id) });
        void queryClient.invalidateQueries({ queryKey: keys.me });
        // R156-06: Access withdrawn – My day reads new (nothing from the withdrawn project stops)
        void queryClient.invalidateQueries({ queryKey: keys.myDay });
        this.revokedListeners.forEach((l) => l(msg.scope));
        return;
      case 'chat-typing':
        chatTyping.set(msg.conversationId, msg.userId);
        return;
      case 'inbox':
        void queryClient.invalidateQueries({ queryKey: ['messenger'] });
        void queryClient.invalidateQueries({ queryKey: ['planning'] });
        void queryClient.invalidateQueries({ queryKey: keys.notifications });
        return;
      case 'me-changed':
        // A person can lose leadership outside the current workspace subscription.
        queryClient.removeQueries({ queryKey: ['capacity'], type: 'inactive' });
        void queryClient.resetQueries({ queryKey: ['capacity'], predicate: q => q.queryKey[2] === 'led' });
        void queryClient.invalidateQueries({ queryKey: ['capacity'], predicate: q => q.queryKey[2] !== 'led' });
        void queryClient.invalidateQueries({ queryKey: ['messenger'] });
        for (const queryKey of [['admin'], ['appearance'], keys.config]) void queryClient.invalidateQueries({ queryKey });
        void queryClient.invalidateQueries({ queryKey: keys.me });
        // Project maps of the lobby (new/decigenated projects, renamings)
        void queryClient.invalidateQueries({ queryKey: ['ws'], predicate: (q) => q.queryKey[2] === 'projects' });
        return;
    }
  }
}

/** Applying event to the cache – the same data that would also write its own change */
function resetSearch() {
  void queryClient.cancelQueries({queryKey:['full-search']});
  void queryClient.resetQueries({queryKey:['full-search']});
}

export function applyEvent(e: EventDto) {
  if (/access|member|^file\.(changed|removed)$/.test(e.type) || e.type==='project.updated' || e.type==='workspace.updated') resetSearch();
  else void queryClient.invalidateQueries({queryKey:['full-search'],refetchType:'active'});
  if (e.scope.type === 'project') return applyProjectEvent(e);
  const wsId = e.scope.id;
  switch (e.type) {
    case 'plan.library.changed':
      void queryClient.invalidateQueries({ queryKey: ['ws', wsId, 'plan-modules'] });
      return;
    case 'profile.changed': {
      void queryClient.invalidateQueries({ queryKey: keys.members(wsId) });
      void queryClient.invalidateQueries({ queryKey: keys.notifications });
      return;
    }
    case 'settings.changed': {
      void queryClient.invalidateQueries({ queryKey: ['capacity', wsId] });
      for (const queryKey of [['admin'], ['appearance'], keys.config]) void queryClient.invalidateQueries({ queryKey });
      break;
    }
    case 'workspace.deleted':
      queryClient.removeQueries({ queryKey: ['ws', wsId] });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      return;
    case 'workspace.updated': {
      void queryClient.invalidateQueries({ queryKey: ['capacity', wsId] });
      const p = e.payload as { name: string; version: number };
      queryClient.setQueryData<WorkspaceDto>(keys.workspace(wsId), (old) => (old && old.version < p.version ? { ...old, ...p } : old));
      queryClient.setQueryData<MeDto | null>(keys.me, (old) =>
        old ? { ...old, workspaces: old.workspaces.map((w) => (w.id === wsId && w.version < p.version ? { ...w, ...p } : w)) } : old,
      );
      void queryClient.invalidateQueries({ queryKey: keys.adminWorkspaces });
      return;
    }
    case 'member.changed': {
      const m = e.payload as MemberDto;
      queryClient.setQueryData<Snapshot<MemberDto>>(keys.members(wsId), (old) => {
        if (!old) return old;
        const existing = old.items.find((x) => x.userId === m.userId);
        if (existing && existing.version >= m.version) return { ...old, cursor: e.seq };
        const items = existing ? old.items.map((x) => (x.userId === m.userId ? m : x)) : [...old.items, m].sort((a, b) => a.name.localeCompare(b.name, locale));
        return { items, cursor: e.seq };
      });
      return;
    }
    case 'member.removed':
      queryClient.setQueryData<Snapshot<MemberDto>>(keys.members(wsId), (old) =>
        old ? { items: old.items.filter((x) => x.userId !== e.entityId), cursor: e.seq } : old,
      );
      return;
    case 'invitation.changed':
      void queryClient.invalidateQueries({ queryKey: keys.invitations(wsId) });
      void queryClient.invalidateQueries({ predicate: q => q.queryKey[0] === 'p' && q.queryKey[2] === 'pending-members' });
      return;
    case 'project.trashed':
    case 'project.purged':
    case 'project.workspace.changed':
      // ADR 0125: Reload lobby (running, archive, wastebasket)
      void queryClient.invalidateQueries({ queryKey: ['ws', wsId] });
      void queryClient.invalidateQueries({ queryKey: ['trash', wsId] });
      return;
  }
}

const pendingViews = new Map<string, ReturnType<typeof setTimeout>>();
function refreshViews(pid: string) {
  if (pendingViews.has(pid)) return;
  pendingViews.set(
    pid,
    setTimeout(() => {
      pendingViews.delete(pid);
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'table'], refetchType: 'active' });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'calendar'], refetchType: 'active' });
      // P26: Draw dependencies in open details (title, done)
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'deps'], refetchType: 'active' });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskLinks'], refetchType: 'active' });
    }, 250),
  );
}

function applyProjectEvent(e: EventDto) {
  const pid = e.scope.id;
  if (e.type === 'journal.comment.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'journal', 'comments'] });
  if (e.type === 'journal.changed') { void queryClient.invalidateQueries({ queryKey: ['p', pid, 'journal'] }); void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] }); }
  if (e.type !== 'task.changed' && /^(task|list|status|area|project)\./.test(e.type)) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'statistics'], refetchType: 'active' });
  if (e.type === 'profile.changed') { void queryClient.invalidateQueries({ queryKey: keys.snapshot(pid) }); void queryClient.invalidateQueries({ queryKey: keys.notifications }); return; }
  if (e.type === 'settings.changed') {
    for (const queryKey of [['admin'], ['appearance'], keys.config]) void queryClient.invalidateQueries({ queryKey });
    return;
  }
  // History is a reading view of the event log: reloading open sequences in a targeted manner
  if (e.type.startsWith('task.') || e.type.startsWith('comment.') || e.type.startsWith('attachment.') || e.type.startsWith('list.') || e.type.startsWith('section.') || e.type.startsWith('file.') || e.type === 'page.changed' || e.type === 'page.removed' || e.type === 'talk.topic.changed' || e.type === 'approval.changed' || e.type.startsWith('area.') || e.type === 'project.updated') {
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'activity'], refetchType: 'active' });
  }
  // My day reads across projects: reloading when tasks change when it is open
  if (e.type.startsWith('task.')) void queryClient.invalidateQueries({ queryKey: keys.myDay, refetchType: 'active' });
  // R156-06: Re-reading building blocks of My Day (Agenda, Wait for Me) in case of appropriate changes – only identifier
  // of the event counts, content reads the checked query
  if (/^(event|shift|approval|decision)\./.test(e.type) || e.type === 'access.changed' || e.type.startsWith('project.'))
    void queryClient.invalidateQueries({ queryKey: [...keys.myDay, 'blocks'], refetchType: 'active' });
  // Progress in the list header (counter in the snapshot): bundled reload instead of at each event
  if (e.type === 'task.changed' || e.type === 'task.removed') refreshCounts(pid);
  // Table and Calendar (P16) are server views (sorted, filtered): bundled reload when open
  if (e.type.startsWith('task.') || e.type.startsWith('list.') || e.type.startsWith('status.') || e.type === 'label.removed' || e.type.startsWith('field.')) refreshViews(pid);
  // Stage C: “changed since” on open approvals – for changes to task, note or file
  if (e.type === 'task.changed') refreshTaskReferences(pid);
  if (e.type === 'page.changed' || e.type.startsWith('file.')) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvals'], refetchType: 'active' });
  if (e.type === 'share.changed') void queryClient.invalidateQueries({ queryKey: ['shares', pid] });
  // ADR 0064: Project input – Reload list, task and forms specifically (only if open)
  if (e.type.startsWith('intake.')) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'intake'], refetchType: 'active' });
  // ADR 0250: tab counter input/release
  if (e.type.startsWith('intake.') || e.type.startsWith('approval.')) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'waiting'], refetchType: 'active' });
  if (e.type === 'page.changed' || e.type === 'page.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'pages', 'excerpts'], refetchType: 'active' });
  // ADR 0072: Dates
  if (e.type === 'event.changed' || e.type === 'event.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'events'], refetchType: 'active' });
  // ADR 0080: Persons and registrations – payload only identifiers, read via the tested ways
  if (e.type === 'people.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'people'], refetchType: 'active' });
  // ADR 0082: Budget & Costs
  if (e.type === 'resource.changed' || e.type === 'shift.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'resources'], refetchType: 'active' });
  if (e.type === 'goal.changed' || e.type === 'risk.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'goals'], refetchType: 'active' });
  if (e.type === 'poll.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'polls'], refetchType: 'active' });
  if (e.type === 'time.changed' || e.type === 'budget.changed') {
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'report'], refetchType: 'active' });
  }
  if (e.type === 'time.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'time'], refetchType: 'active' });
  // F11 (ADR 0289)
  if (e.type === 'task.agents') void queryClient.invalidateQueries({ queryKey: ['agents', e.entityId] });
  if (e.type === 'task.jira') void queryClient.invalidateQueries({ queryKey: ['task-jira', e.entityId] });
  if (e.type === 'task.effort') {
    void queryClient.invalidateQueries({ queryKey: ['task-effort', e.entityId] });
    void queryClient.invalidateQueries({ queryKey: ['capacity'], refetchType: 'active' });
  }
  if (e.type === 'budget.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'budget'], refetchType: 'active' });
  // ADR 0339: Minutes on site
  if (e.type === 'inspection.changed' || e.type === 'inspection.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'inspections'], refetchType: 'active' });
  if (e.type === 'material.changed' || e.type === 'material.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'resources', 'materials'], refetchType: 'active' });
  // ADR 0357: Tables in the plan follow the guest list
  if (e.type === 'floorplan.changed' || e.type === 'floorplan.removed' || e.type === 'people.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'plans'], refetchType: 'active' });
  if (e.type === 'runsheet.changed' || e.type === 'runsheet.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'runsheets'], refetchType: 'active' });
  // ADR 0077: Decision Requests – Register, Page, Next Steps
  if (e.type === 'decision.changed') {
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'decisions'], refetchType: 'active' });
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'register'], refetchType: 'active' });
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'nextsteps'], refetchType: 'active' });
  }
  // ADR 0071: Releases register (approvals, decisions in conversations)
  if (e.type === 'approval.run.changed' || e.type === 'approval.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvalRuns'], refetchType: 'active' });
  if (e.type === 'approval.changed' || e.type === 'talk.topic.changed' || e.type === 'talk.topic.removed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'register'], refetchType: 'active' });
  // ADR 0066: Rules and Runs
  if (e.type.startsWith('automation.')) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'automations'], refetchType: 'active' });
  // 0.155 (ADR 0157): The server calculates signals from the tools – only reload when open
  if (/^(event|shift|resource|budget|time|goal|risk|doc|page|link|people|access|project)\./.test(e.type)) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'signals'], refetchType: 'active' });
  // ADR 0170 (W3): Status requirements and status requirements for each task
  if (e.type === 'status.rule.changed' || e.type === 'field.removed' || e.type === 'field.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'statusRules'] });
  if (e.type.startsWith('task.') || e.type === 'approval.changed' || e.type === 'status.rule.changed') void queryClient.invalidateQueries({ queryKey: ['p', pid, 'transitions'], refetchType: 'active' });
  // ADR 0167 (W1): Condition and title of references follow the content (done, canceled, renamed) – only open lists
  if (e.type !== 'task.changed' && /^(task|comment|approval|event|decision|page|talk|goal|risk|shift|intake)\./.test(e.type)) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'], refetchType: 'active' });
  if (e.type.startsWith('comment.')) void queryClient.invalidateQueries({ queryKey: ['p', pid, 'journal'], refetchType: 'active' });
  // Project Island W12: next steps are calculated by the server – reloaded in a targeted manner if appropriate changes are made (only if open)
  if (e.type.startsWith('task.') || e.type.startsWith('file.') || e.type === 'approval.changed' || e.type.startsWith('talk.') || e.type === 'link.changed' || e.type === 'access.changed')
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'nextsteps'], refetchType: 'active' });
  switch (e.type) {
    case 'section.changed':
      return upsertSection(pid, e.payload as SectionDto);
    case 'section.removed': {
      const p = e.payload as { id: string };
      removeSection(pid, p.id);
      return;
    }
    case 'label.changed':
      return upsertLabel(pid, e.payload as LabelDto);
    case 'label.removed':
      return removeLabel(pid, e.entityId!);
    case 'field.changed':
      return upsertField(pid, e.payload as CustomFieldDto);
    case 'field.removed':
      return removeField(pid, e.entityId!);
    // P25: Shared views – small, so just reload
    case 'approval.changed': {
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvals', 'reference'] });
      // Stage C: Reloading content approvals and “needs attention”
      const a = e.payload as { kind: string; targetId: string };
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvals', a.kind, a.targetId] });
      // W08: approval status on the file in the shelf
      if (a.kind === 'file') {
        void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
        void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      }
      void queryClient.invalidateQueries({ queryKey: keys.overview(pid), refetchType: 'active' });
      return;
    }
    case 'link.changed':
      // ADR 0227: Participants in tasks (roles change with the relationship)
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskContacts'], refetchType: 'active' });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'journal'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
      // ADR 0116: Costs of tasks/tasks at positions hanging from links
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'budget'], refetchType: 'active' });
      return;
    case 'page.pinned':
    case 'file.pinned':
    case 'talk.pinned':
      void queryClient.invalidateQueries({ queryKey: keys.pins(pid) });
      void queryClient.invalidateQueries({ queryKey: keys.overview(pid) });
      return;
    case 'tags.changed':
      // 0.152: Tags/Shared File Views – New terms and counters (visibility is decided by the server per person)
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filetags'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'fileviews'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      return;
    case 'view.changed':
    case 'view.removed':
      void queryClient.invalidateQueries({ queryKey: keys.views(pid) });
      return;
    case 'file.changed':
      // File ↔ Task (file) also counts as a link (Audit F10)
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
      return upsertFile(pid, e.payload as FileDto);
    case 'file.comment.changed': {
      // W08: File feedback and counter/“new” in the shelf
      const p = e.payload as { fileId: string };
      void queryClient.invalidateQueries({ queryKey: keys.fileComments(pid, p.fileId) });
      // F02: Occasions of open tasks (assigned feedback) follow
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskfeedback'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      return;
    }
    case 'file.removed':
      return removeFile(pid, (e.payload as { id: string }).id);
    case 'folder.changed':
      return upsertFolder(pid, e.payload as FolderDto);
    case 'folder.removed':
      // Content moved up a level: reloading of storage specifically
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      return;
    case 'talk.topic.changed':
      return upsertTopic(pid, e.payload as TopicDto);
    case 'talk.topic.removed':
      return removeTopic(pid, (e.payload as { id: string }).id);
    case 'talk.post.changed':
      return upsertPost(pid, e.payload as PostDto);
    case 'talk.post.removed': {
      const p = e.payload as { id: string; topicId: string };
      queryClient.setQueryData<TopicDetailDto>(keys.topic(pid, p.topicId), (old) => (old ? { ...old, posts: old.posts.filter((x) => x.id !== p.id) } : old));
      return;
    }
    case 'talk.message.changed':
      return upsertMessage(pid, e.payload as ChatMessageDto);
    case 'talk.message.removed':
      return removeMessage(pid, (e.payload as { id: string }).id);
    case 'page.changed':
      return upsertPage(pid, e.payload as PageDto);
    case 'page.removed': {
      const p = e.payload as { id: string; ids: string[]; purged?: boolean };
      removePages(pid, p.ids ?? [p.id]);
      void queryClient.invalidateQueries({ queryKey: keys.pageTrash(pid) });
      return;
    }
    case 'page.comment.changed':
      return upsertPageComment(pid, e.payload as PageCommentDto);
    case 'page.comment.removed': {
      const p = e.payload as { id: string; pageId: string };
      queryClient.setQueryData<{ items: PageCommentDto[] }>(keys.pageComments(pid, p.pageId), (old) => (old ? { items: old.items.filter((x) => x.id !== p.id) } : old));
      refreshOpenComments(pid, p.pageId);
      return;
    }
    case 'checklist.changed':
      return upsertChecklistItem(pid, e.payload as ChecklistItemDto);
    case 'checklist.removed': {
      const p = e.payload as { id: string; taskId: string };
      return removeChecklistItem(pid, p.taskId, p.id);
    }
    case 'comment.changed': {
      const c = e.payload as CommentDto;
      return upsertComment(pid, c);
    }
    case 'comment.removed': {
      const p = e.payload as { id: string; taskId: string };
      return removeComment(pid, p.taskId, p.id);
    }
    case 'attachment.changed': {
      const a = e.payload as AttachmentDto;
      // “To tasks” in the tray (list and counter) follows the appendices
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'fileattachments'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      return upsertAttachment(pid, a);
    }
    case 'attachment.removed': {
      const p = e.payload as { id: string; taskId: string };
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'fileattachments'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
      queryClient.setQueryData<{ items: AttachmentDto[] }>(keys.attachments(pid, p.taskId), (old) => (old ? { items: old.items.filter((x) => x.id !== p.id) } : old));
      return;
    }
    case 'task.changed':
      return upsertTask(pid, e.payload as TaskDto);
    case 'task.removed':
      return removeTask(pid, e.entityId!);
    case 'list.changed':
      return upsertList(pid, e.payload as TaskListDto);
    case 'area.changed':
      return upsertArea(pid, e.payload as AreaDto);
    case 'area.removed':
      // Contents of all tools have migrated up one level: Reloading project in a targeted manner
      void queryClient.invalidateQueries({ queryKey: keys.project(pid) });
      return;
    case 'access.changed':
      // Cached folders can reopen a revoked preview even when the direct request fails.
      // Reset before the project invalidation below, including inactive queries.
      for (const q of queryClient.getQueryCache().findAll({ queryKey: ['p', pid] })) {
        if (['file', 'files', 'filetrash', 'filequery', 'file-preview'].includes(String(q.queryKey[2]))) q.reset();
      }
      // Access Area (P15): Visibility, team or area of a content changed – all new in this project
      // load; input and my day can lose or win entries
      // ADR 0167 (W1): Reference lists that no one shows right now, not to leave with old titles
      queryClient.removeQueries({ queryKey: ['p', pid, 'links'], type: 'inactive' });
      queryClient.removeQueries({ queryKey: ['p', pid, 'taskLinks'], type: 'inactive' });
      void queryClient.invalidateQueries({ queryKey: keys.project(pid) });
      void queryClient.invalidateQueries({ queryKey: keys.notifications });
      return;
    case 'status.changed':
      return upsertStatus(pid, e.payload as TaskStatusDto);
    case 'board.ordered':
      // ADR 0172: one column has been redistributed (old stock/collision) – only reloading the tasks
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'tasks'] });
      return;
    case 'list.merged':
    case 'status.removed':
    case 'status.cleared':
      // Many tasks affected at once: structure and tasks reloaded in a targeted manner instead of individual events
      void queryClient.invalidateQueries({ queryKey: keys.project(pid) });
      return;
    case 'project.updated': {
      const p = e.payload as { name: string; color: string | null; archived: boolean; version: number };
      queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) =>
        old && old.project.version < p.version ? { ...old, project: withPendingProject(pid, { ...old.project, ...p }) } : old,
      );
      return;
    }
    case 'project.member.changed':
    case 'project.member.removed':
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvalRuns'] });
      // Guest list of the line (releases, P21) with reload
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'guests'] });
      void queryClient.invalidateQueries({ queryKey: keys.snapshot(pid) });
      return;
    case 'project.invitation.changed':
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'pending-members'] });
      return;
    case 'list.removed':
      void queryClient.invalidateQueries({ queryKey: keys.snapshot(pid) });
      return;
  }
}

const byPos = <T extends { position: string; id: string }>(a: T, b: T) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1);

/* ---------- Conversations (P13) ---------- */

/** Who has just which part of the conversations open (there is new is immediately read) */
export const talkViewing = { chat: null as string | null, topic: null as string | null };
const chatViews = new Map<object, string>();
export function viewChat(owner: object, projectId: string | null) {
  if (projectId) chatViews.set(owner, projectId); else chatViews.delete(owner);
  talkViewing.chat = [...chatViews.values()].at(-1) ?? null;
}

export function upsertTopic(pid: string, t: TopicDto) {
  const me = presence.meId;
  for (const state of ['open', 'resolved'] as const) {
    patchLive<{ items: TopicListItemDto[] }>(keys.topics(pid, state), (old) => {
      if (!old) return old;
      const cur = old.items.find((x) => x.id === t.id);
      if (cur && cur.version > t.version) return old;
      const belongs = state === 'open' ? !t.resolvedAt : !!t.resolvedAt;
      const rest = old.items.filter((x) => x.id !== t.id);
      if (!belongs) return { items: rest };
      const newer = !cur || cur.lastActivityAt < t.lastActivityAt;
      const unread = talkViewing.topic === t.id ? false : !cur || newer ? t.lastAuthorId !== me : cur.unread;
      return { items: [{ ...t, unread }, ...rest].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)) };
    });
  }
  const detail = queryClient.getQueryData<TopicDetailDto>(keys.topic(pid, t.id));
  // Audit 0.36 F09: new decision – references are only in the subject (with visual inspection): targeted reloading
  if (detail && (t.decision?.id ?? null) !== (detail.decisions?.[0]?.id ?? null)) void queryClient.invalidateQueries({ queryKey: keys.topic(pid, t.id) });
  queryClient.setQueryData<TopicDetailDto>(keys.topic(pid, t.id), (old) => (old && old.topic.version <= t.version ? { ...old, topic: t } : old));
  // “Needs attention” counts pending decisions
  void queryClient.invalidateQueries({ queryKey: keys.overview(pid), refetchType: 'active' });
  // Counter in the tab: from the list, otherwise reload
  const open = queryClient.getQueryData<{ items: TopicListItemDto[] }>(keys.topics(pid, 'open'));
  if (open) patchLive<TalkStateDto>(keys.talk(pid), (old) => (old ? { ...old, topicsUnread: open.items.filter((x) => x.unread).length } : old));
  else void queryClient.invalidateQueries({ queryKey: keys.talk(pid) });
}

export function removeTopic(pid: string, id: string) {
  for (const state of ['open', 'resolved'] as const)
    queryClient.setQueryData<{ items: TopicListItemDto[] }>(keys.topics(pid, state), (old) => (old ? { items: old.items.filter((x) => x.id !== id) } : old));
  queryClient.removeQueries({ queryKey: keys.topic(pid, id) });
  void queryClient.invalidateQueries({ queryKey: keys.talk(pid) });
}

export function upsertPost(pid: string, p: PostDto) {
  queryClient.setQueryData<TopicDetailDto>(keys.topic(pid, p.topicId), (old) => {
    if (!old) return old;
    const cur = old.posts.find((x) => x.id === p.id);
    if (cur && cur.version > p.version) return old;
    return { ...old, posts: cur ? old.posts.map((x) => (x.id === p.id ? p : x)) : [...old.posts, p] };
  });
}

export function upsertMessage(pid: string, m: ChatMessageDto) {
  void queryClient.invalidateQueries({ queryKey: ['messenger'] });
  let isNew = false;
  queryClient.setQueryData<InfiniteData<ChatPageDto>>(keys.chat(pid), (old) => {
    if (!old) return old;
    const pages = old.pages.map((pg) => ({ ...pg, items: pg.items.map((x) => (x.id === m.id && x.version <= m.version ? m : x)) }));
    if (!old.pages.some((pg) => pg.items.some((x) => x.id === m.id))) {
      isNew = true;
      const [first, ...rest] = pages;
      if (first) first.items = [...first.items, m];
      return { ...old, pages: [first!, ...rest] };
    }
    return { ...old, pages };
  });
  if (!queryClient.getQueryData(keys.chat(pid))) isNew = true;
  // Unread only for messages of others, if the chat is not open
  if (isNew && m.authorId !== presence.meId && talkViewing.chat !== pid) {
    patchLive<TalkStateDto>(keys.talk(pid), (old) => (old && (!old.chatReadAt || old.chatReadAt < m.createdAt) ? { ...old, chatUnread: old.chatUnread + 1 } : old));
  }
}


/**
 * Stage D (cause p13): A live event patches the cache; but if a query is running for this key (e.g. shortly
 * after opening), its response with the older status overwrites the change.
 */
export function patchLive<T>(key: readonly unknown[], update: (old: T | undefined) => T | undefined) {
  const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  if (query?.state.fetchStatus !== 'fetching') return void queryClient.setQueryData<T>(key, update);
  // A running first query cannot be canceled (TanStack attaches itself) – reloaded after its end
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((e) => {
    if (e.query !== query || query.state.fetchStatus !== 'idle') return;
    stop();
    void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'all' });
  });
}

export function removeMessage(pid: string, id: string) {
  queryClient.setQueryData<InfiniteData<ChatPageDto>>(keys.chat(pid), (old) => (old ? { ...old, pages: old.pages.map((pg) => ({ ...pg, items: pg.items.filter((x) => x.id !== id) })) } : old));
}

/* ---------- Notes (P12) ---------- */

/** Add the page to the side tree, waste paper basket and side head (own answer or live event) */
export function upsertPage(pid: string, p: PageDto) {
  const newer = (old: PageDto | undefined) => !old || old.version < p.version || (old.version === p.version && old.updatedAt < p.updatedAt);
  queryClient.setQueryData<{ items: PageDto[] }>(keys.pages(pid), (old) => {
    if (!old) return old;
    const cur = old.items.find((x) => x.id === p.id);
    if (cur && !newer(cur)) return old;
    const rest = old.items.filter((x) => x.id !== p.id);
    return { items: p.archivedAt ? rest : [...rest, p].sort(byPos) };
  });
  queryClient.setQueryData<PageDetailDto>(keys.page(pid, p.id), (old) => (old && newer(old) ? { ...old, ...p } : old));
  if (!p.archivedAt) queryClient.setQueryData<{ items: PageDto[] }>(keys.pageTrash(pid), (old) => (old ? { items: old.items.filter((x) => x.id !== p.id) } : old));
  // New co-writers: Reload the head of the open page
  const head = queryClient.getQueryData<PageDetailDto>(keys.page(pid, p.id));
  if (head && p.updatedBy && !head.contributors.includes(p.updatedBy)) void queryClient.invalidateQueries({ queryKey: keys.page(pid, p.id), refetchType: 'active' });
}

export function removePages(pid: string, ids: string[]) {
  queryClient.setQueryData<{ items: PageDto[] }>(keys.pages(pid), (old) => (old ? { items: old.items.filter((x) => !ids.includes(x.id)) } : old));
  for (const id of ids) queryClient.setQueryData<PageDetailDto>(keys.page(pid, id), (old) => (old ? { ...old, archivedAt: old.archivedAt ?? new Date().toISOString() } : old));
}

export function upsertPageComment(pid: string, c: PageCommentDto) {
  queryClient.setQueryData<{ items: PageCommentDto[] }>(keys.pageComments(pid, c.pageId), (old) => {
    if (!old) return old;
    const cur = old.items.find((x) => x.id === c.id);
    if (cur && cur.version > c.version) return old;
    return { items: cur ? old.items.map((x) => (x.id === c.id ? c : x)) : [...old.items, c] };
  });
  refreshOpenComments(pid, c.pageId);
}

function refreshOpenComments(pid: string, pageId: string) {
  const items = queryClient.getQueryData<{ items: PageCommentDto[] }>(keys.pageComments(pid, pageId))?.items;
  if (!items) return;
  const open = items.filter((x) => x.id === x.threadId && !x.resolvedAt).length;
  queryClient.setQueryData<PageDetailDto>(keys.page(pid, pageId), (old) => (old ? { ...old, openComments: open } : old));
}

/** Sort the list into the project snapshot (own answer or live event) */
/** Add area (P14) to the snapshot (own response or live event) */
export function upsertArea(pid: string, a: AreaDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.areas.find((x) => x.id === a.id);
    if (ex && ex.version > a.version) return old;
    const areas = ex ? old.areas.map((x) => (x.id === a.id ? a : x)) : [...old.areas, a];
    return { ...old, areas: areas.sort(byPos) };
  });
}

export function upsertList(pid: string, l: TaskListDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.lists.find((x) => x.id === l.id);
    if (ex && ex.version >= l.version) return old;
    const lists = ex ? old.lists.map((x) => (x.id === l.id ? l : x)) : [...old.lists, l];
    return { ...old, lists: lists.sort(byPos) };
  });
}

export function upsertStatus(pid: string, s: TaskStatusDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.statuses.find((x) => x.id === s.id);
    if (ex && ex.version >= s.version) return old;
    const statuses = ex ? old.statuses.map((x) => (x.id === s.id ? s : x)) : [...old.statuses, s];
    return { ...old, statuses: statuses.sort(byPos) };
  });
}

// Fixed windows keep derived views updating even under continuous writes.
// Actual approval events, removals and access changes retain their immediate handling.
const referenceTimers = new Set<string>();
export function refreshTaskReferences(pid: string) {
  if (referenceTimers.has(pid)) return;
  referenceTimers.add(pid);
  setTimeout(() => {
    referenceTimers.delete(pid);
    for (const kind of ['links', 'approvals']) {
      void queryClient.invalidateQueries({ queryKey: ['p', pid, kind], refetchType: 'active' });
    }
  }, 500);
}

const countTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Counter open/completed per list come with the snapshot; reload bundled after task changes (3 s) – redraw less often */
export function refreshCounts(pid: string) {
  if (countTimers.has(pid)) return;
  countTimers.set(
    pid,
    setTimeout(() => {
      countTimers.delete(pid);
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'statistics'], refetchType: 'active' });
      void queryClient.invalidateQueries({ queryKey: keys.snapshot(pid), refetchType: 'active' });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'overview'], refetchType: 'active' });
    }, 3000),
  );
}

export function upsertSection(pid: string, x: SectionDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.sections.find((s) => s.id === x.id);
    if (ex && ex.version >= x.version) return old;
    const sections = ex ? old.sections.map((s) => (s.id === x.id ? x : s)) : [...old.sections, x];
    return { ...old, sections: sections.sort(byPos) };
  });
}

/** Section resolved: his tasks are without section in the list (without new version) */
export function removeSection(pid: string, id: string) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => (old ? { ...old, sections: old.sections.filter((s) => s.id !== id) } : old));
  patchAllTasks(pid, (t) => (t.sectionId === id ? { ...t, sectionId: null } : t));
}

export function upsertLabel(pid: string, x: LabelDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.labels.find((l) => l.id === x.id);
    if (ex && ex.version >= x.version) return old;
    const labels = ex ? old.labels.map((l) => (l.id === x.id ? x : l)) : [...old.labels, x];
    return { ...old, labels: labels.sort((a, b) => a.name.localeCompare(b.name, locale)) };
  });
}

/** P18: own field created/modified – order by position */
export function upsertField(pid: string, x: CustomFieldDto) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => {
    if (!old) return old;
    const ex = old.fields.find((f) => f.id === x.id);
    if (ex && ex.version > x.version) return old;
    const fields = ex ? old.fields.map((f) => (f.id === x.id ? x : f)) : [...old.fields, x];
    // remote selection values also disappear from loaded tasks
    if (ex && x.kind === 'select') {
      const keep = new Set(x.options.map((o) => o.id));
      patchAllTasks(pid, (t) => (x.id in t.fields && !keep.has(String(t.fields[x.id])) ? { ...t, fields: omit(t.fields, x.id) } : t));
    }
    // ADR 0239: “Multiple people” – the first one remains for each task (as on the server)
    if (ex?.multiple && !x.multiple) {
      patchAllTasks(pid, (t) => {
        const v = t.fields[x.id];
        return Array.isArray(v) ? { ...t, fields: v.length ? { ...t.fields, [x.id]: v[0]! } : omit(t.fields, x.id) } : t;
      });
    }
    return { ...old, fields: fields.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1)) };
  });
}

/** Field deleted: Values disappear from tasks, tasks remain */
export function removeField(pid: string, id: string) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => (old ? { ...old, fields: old.fields.filter((f) => f.id !== id) } : old));
  patchAllTasks(pid, (t) => (id in t.fields ? { ...t, fields: omit(t.fields, id) } : t));
}

const omit = <T extends Record<string, unknown>>(o: T, k: string): T => {
  const { [k]: _gone, ...rest } = o;
  return rest as T;
};

/** Label deleted: tasks only lose the task */
export function removeLabel(pid: string, id: string) {
  queryClient.setQueryData<ProjectSnapshotDto>(keys.snapshot(pid), (old) => (old ? { ...old, labels: old.labels.filter((l) => l.id !== id) } : old));
  patchAllTasks(pid, (t) => (t.labelIds.includes(id) ? { ...t, labelIds: t.labelIds.filter((x) => x !== id) } : t));
}

/** Apply a change without a jump to all loaded tasks (pages, individual tasks, subtasks) */
function patchAllTasks(pid: string, fn: (t: TaskDto) => TaskDto) {
  for (const state of ['open', 'done'] as const) {
    queryClient.setQueryData<TaskPages>(keys.tasks(pid, state), (old) => (old ? { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.map(fn) })) } : old));
  }
  queryClient.setQueriesData<TaskDto>({ queryKey: ['p', pid, 'task'] }, (old) => (old ? fn(old) : old));
  queryClient.setQueriesData<{ items: TaskDto[] }>({ queryKey: ['p', pid, 'subtasks'] }, (old) => (old ? { items: old.items.map(fn) } : old));
}

export function upsertChecklistItem(pid: string, c: ChecklistItemDto) {
  queryClient.setQueryData<{ items: ChecklistItemDto[] }>(keys.checklist(pid, c.taskId), (old) => {
    if (!old) return old;
    const ex = old.items.find((x) => x.id === c.id);
    if (ex && ex.version > c.version) return old;
    const items = ex ? old.items.map((x) => (x.id === c.id ? c : x)) : [...old.items, c];
    return { items: items.sort(byPos) };
  });
}

export function removeChecklistItem(pid: string, taskId: string, id: string) {
  queryClient.setQueryData<{ items: ChecklistItemDto[] }>(keys.checklist(pid, taskId), (old) => (old ? { items: old.items.filter((x) => x.id !== id) } : old));
}

/* ---------- File (package P11) ---------- */

type FolderContent = FolderContentDto;

/**
 * Sort file into the filing caches (own response or live event): replace/add to their folder, remove from all
 * other folders; in the Trash, if deleted.
 */
export function upsertFile(pid: string, f: FileDto) {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' });
  for (const [key, old] of queryClient.getQueriesData<FolderContent>({ queryKey: ['p', pid, 'files'] })) {
    if (!old) continue;
    const folderKey = key[3] as string;
    const ex = old.files.find((x) => x.id === f.id);
    if (ex && ex.version > f.version) continue;
    const belongs = !f.deletedAt && (f.folderId ?? 'root') === folderKey;
    const files = old.files.filter((x) => x.id !== f.id);
    queryClient.setQueryData<FolderContent>(key, { ...old, files: belongs ? [...files, f].sort(byName) : files });
  }
  queryClient.setQueryData<{ items: FileDto[] }>(keys.fileTrash(pid), (old) =>
    old ? { items: f.deletedAt ? [f, ...old.items.filter((x) => x.id !== f.id)] : old.items.filter((x) => x.id !== f.id) } : old,
  );
  void queryClient.invalidateQueries({ queryKey: keys.fileVersions(pid, f.id) });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskfiles'] });
  // Counters (paper basket, attachments) come with the folder contents: quietly reload the open folder
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
}

export function removeFile(pid: string, id: string) {
  void queryClient.resetQueries({ queryKey: ['p', pid, 'file', id] });
  void queryClient.resetQueries({ queryKey: ['p', pid, 'file-preview', id] });
  for (const [key, old] of queryClient.getQueriesData<FolderContent>({ queryKey: ['p', pid, 'files'] })) {
    if (old?.files.some((x) => x.id === id)) queryClient.setQueryData<FolderContent>(key, { ...old, files: old.files.filter((x) => x.id !== id) });
  }
  queryClient.setQueryData<{ items: FileDto[] }>(keys.fileTrash(pid), (old) => (old ? { items: old.items.filter((x) => x.id !== id) } : old));
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'taskfiles'] });
}

export function upsertFolder(pid: string, f: FolderDto) {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' });
  for (const [key, old] of queryClient.getQueriesData<FolderContent>({ queryKey: ['p', pid, 'files'] })) {
    if (!old) continue;
    const ex = old.folders.find((x) => x.id === f.id);
    if (ex && ex.version > f.version) continue;
    queryClient.setQueryData<FolderContent>(key, { ...old, folders: [...old.folders.filter((x) => x.id !== f.id), f].sort(byName) });
  }
}

/**
 * My day without flickering: an instant update of a familiar task there (open ↔ done today).
 */
function patchMyDay(t: TaskDto) {
  if (t.id.startsWith('tmp-')) return;
  queryClient.setQueryData<MyDayDto>(keys.myDay, (old) => {
    if (!old) return old;
    const known = [...old.items, ...old.doneToday].find((x) => x.id === t.id);
    if (!known || known.version > t.version) return old;
    const merged: MyTaskDto = { ...known, ...t };
    const items = old.items.filter((x) => x.id !== t.id);
    const doneToday = old.doneToday.filter((x) => x.id !== t.id);
    return merged.completedAt ? { ...old, items, doneToday: [merged, ...doneToday] } : { ...old, items: [...items, merged], doneToday };
  });
}

/** Personal note in the My-Tag-Stand follow */
export function setMyDayPinned(t: TaskDto & { pinned?: boolean; listName?: string | null }, pinned: boolean) {
  queryClient.setQueryData<MyDayDto>(keys.myDay, (old) => {
    if (!old) return old;
    const known = old.items.find((x) => x.id === t.id);
    if (known) return { ...old, items: old.items.map((x) => (x.id === t.id ? { ...x, pinned } : x)).filter((x) => x.pinned || x.assigneeIds.length > 0) };
    return pinned ? { ...old, items: [...old.items, { ...t, pinned: true, listName: t.listName ?? null }] } : old;
  });
}

type CommentPages = InfiniteData<CommentPageDto, string>;

/** Sort comment (own response or live event); order by time, latest page = pages[0] */
export function upsertComment(pid: string, c: CommentDto) {
  void queryClient.invalidateQueries({ queryKey: keys.comments(pid, c.taskId), predicate: q => q.queryKey.length > 4 });
  queryClient.setQueryData<CommentPages>(keys.comments(pid, c.taskId), (old) => {
    if (!old) return old;
    const exists = old.pages.some((p) => p.items.some((x) => x.id === c.id));
    if (exists) return { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.map((x) => (x.id === c.id ? (x.version > c.version ? x : c) : x)) })) };
    const [first, ...rest] = old.pages;
    if (!first) return old;
    const items = [...first.items, c].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
    return { ...old, pages: [{ ...first, items }, ...rest] };
  });
}

export function removeComment(pid: string, taskId: string, id: string) {
  void queryClient.invalidateQueries({ queryKey: keys.comments(pid, taskId), predicate: q => q.queryKey.length > 4 });
  queryClient.setQueryData<CommentPages>(keys.comments(pid, taskId), (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.filter((x) => x.id !== id) })) } : old,
  );
}

export function upsertAttachment(pid: string, a: AttachmentDto) {
  queryClient.setQueryData<{ items: AttachmentDto[] }>(keys.attachments(pid, a.taskId), (old) =>
    old ? { items: old.items.some((x) => x.id === a.id) ? old.items.map((x) => (x.id === a.id ? a : x)) : [...old.items, a] } : old,
  );
}

type TaskPages = InfiniteData<TaskPageDto, string>;

/**
 * Sort your task into the cache (own answer or live event – same way). Older versions are never written about
 * newer ones; completed tasks wander from the open list.
 */
// Batch bulk changes and echoed live events. Keep cached cards visible during refresh.
const dirtyCards = new Set<string>();
let cardsTimer: ReturnType<typeof setTimeout> | undefined;
function refreshProjectCards(pid: string) {
  dirtyCards.add(pid);
  if (cardsTimer) return;
  cardsTimer = setTimeout(() => {
    cardsTimer = undefined;
    const ids = new Set(dirtyCards);
    dirtyCards.clear();
    void queryClient.invalidateQueries({ queryKey: ['ws'], predicate: q =>
      q.queryKey[2] === 'projects' && q.queryKey[3] === 'active' &&
      !!(q.state.data as { items?: { id: string }[] } | undefined)?.items?.some(p => ids.has(p.id)) });
  }, 120);
}

export function upsertTask(pid: string, t: TaskDto) {
  if (!t.id.startsWith('tmp-')) refreshProjectCards(pid);
  patchMyDay(t);
  // Stage D (a2 once red): a current query of the details would come with older status – then reload
  if (!t.id.startsWith('tmp-')) patchLive<TaskDto>(keys.task(pid, t.id), (old) => (old && old.version > t.version ? old : t));
  // Approval 0.49 F01: Calendar/Timeline read own queries – immediately adopt confirmed statuses there version-consciously
  // (Follow actions start on the old calendar object). New events load `refreshViews`.
  for (const q of queryClient.getQueryCache().findAll({ queryKey: ['p', pid, 'calendar'] })) {
    const data = q.state.data as { items: TaskDto[] } | undefined;
    const ex = data?.items.find((x) => x.id === t.id);
    if (!ex || ex.version >= t.version) continue;
    patchLive<{ items: TaskDto[] }>(q.queryKey, (old) => (old ? { ...old, items: old.items.map((x) => (x.id === t.id && x.version < t.version ? t : x)) } : old));
  }
  // Subtasks are not in the list, but in their task (package P8)
  if (t.parentId) {
    queryClient.setQueryData<{ items: TaskDto[] }>(keys.subtasks(pid, t.parentId), (old) => {
      if (!old) return old;
      const ex = old.items.find((x) => x.id === t.id);
      if (ex && ex.version > t.version) return old;
      return { items: [...old.items.filter((x) => x.id !== t.id), t].sort(byPos) };
    });
    return;
  }
  for (const state of ['open', 'done'] as const) {
    queryClient.setQueryData<TaskPages>(keys.tasks(pid, state), (old) => {
      if (!old) return old;
      const existing = old.pages.flatMap((p) => p.items).find((x) => x.id === t.id);
      if (existing && existing.version > t.version) return old;
      const belongs = state === 'open' ? !t.completedAt : !!t.completedAt;
      const pages = old.pages.map((p) => ({ ...p, items: p.items.filter((x) => x.id !== t.id) }));
      if (!belongs) return { ...old, pages };
      // Sort into the page whose area covers the position (otherwise at the end of the loaded data)
      const all = pages.flatMap((p) => p.items);
      all.push(t);
      all.sort(compareTasks);
      let i = 0;
      const sized = pages.map((p, idx) => {
        const n = p.items.length + (idx === pages.length - 1 ? 1 : 0);
        const items = all.slice(i, i + n);
        i += n;
        return { ...p, items };
      });
      return { ...old, pages: sized };
    });
  }
}

/**
 * Order as on the server: list, then position (byte comparison like COLLATE "C"), then ID. Compare field by
 * field - a concatenated string, for example, incorrectly sorts "a1V" before "a1".
 */
export function compareTasks(a: TaskDto, b: TaskDto): number {
  if (a.listId !== b.listId) return a.listId < b.listId ? -1 : 1;
  if (a.position !== b.position) return a.position < b.position ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function removeTask(pid: string, id: string) {
  if (!id.startsWith('tmp-')) refreshProjectCards(pid);
  queryClient.removeQueries({ queryKey: keys.task(pid, id), exact: true });
  queryClient.setQueriesData<{ items: TaskDto[] }>({ queryKey: ['p', pid, 'subtasks'] }, (old) => (old?.items.some((x) => x.id === id) ? { items: old.items.filter((x) => x.id !== id) } : old));
  for (const state of ['open', 'done'] as const) {
    queryClient.setQueryData<TaskPages>(keys.tasks(pid, state), (old) =>
      old ? { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.filter((x) => x.id !== id) })) } : old,
    );
  }
}

/**
 * ADR 0364: whoever is writing in which chat – fleeting, expires after 6 s without a new character or as soon
 * as a message arrives from the person (`clear`).
 */
export const chatTyping = {
  state: new Map<string, Map<string, number>>(),
  listeners: new Set<() => void>(),
  version: 0,
  set(cid: string, uid: string) {
    const m = this.state.get(cid) ?? new Map<string, number>();
    m.set(uid, Date.now() + 6000);
    this.state.set(cid, m);
    this.emit();
    setTimeout(() => this.emit(), 6100);
  },
  clear(cid: string, uid: string) {
    if (this.state.get(cid)?.delete(uid)) this.emit();
  },
  of(cid: string): string[] {
    const now = Date.now();
    return [...(this.state.get(cid) ?? new Map<string, number>())].filter(([, until]) => until > now).map(([uid]) => uid);
  },
  emit() {
    this.version++;
    for (const l of this.listeners) l();
  },
  subscribe(fn: () => void) {
    chatTyping.listeners.add(fn);
    return () => {
      chatTyping.listeners.delete(fn);
    };
  },
};

export const realtime = new Realtime();

export function useConnectionStatus(): Status {
  return useSyncExternalStore(realtime.subscribeStatus, realtime.getStatus);
}

/** Subscribe to project stream as soon as the project snapshot with cursor is available */
export function useProjectLive(projectId: string, cursor: number | undefined) {
  useEffect(() => {
    if (cursor === undefined) return;
    return realtime.subscribe({ type: 'project', id: projectId }, cursor);
  }, [projectId, cursor === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Subscribe to Workspace Stream as soon as a snapshot with cursor is available */
export function useWorkspaceLive(workspaceId: string, cursor: number | undefined) {
  useEffect(() => {
    if (cursor === undefined) return;
    return realtime.subscribe({ type: 'workspace', id: workspaceId }, cursor);
  }, [workspaceId, cursor === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
}
