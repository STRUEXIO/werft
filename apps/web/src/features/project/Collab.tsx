import { attachmentLabels } from '../project/attachmentLabels.js';
import { activityText } from './activityText.js';
export { activityText } from './activityText.js';
import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Bell, BellOff, Download, FileText, Paperclip, RotateCcw, Trash2, X } from 'lucide-react';
import { COMMENT_MAX, formatBytes, INLINE_IMAGE_TYPES, splitText } from '@werft/domain';
import type { ActivityDto, AttachmentDto, ProjectMemberDto } from '@werft/contracts';
import { formatWhen, t, locale } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useActivity, useAttachments, useFollow, useMe, useProjectSnapshot } from '../../platform/queries.js';
import { upsertAttachment } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { dismiss, retry, upload, useUploads } from '../../platform/uploads.js';
import { Button } from '../../ui/ui.js';
import { ListSkeleton, Loading } from '../../ui/Skeleton.js';
import { setFollow } from './collabActions.js';
import { Avatar } from './Pickers.js';
import { nameOr } from '../../platform/names.js';
import { splitFences } from './codeFences.js';
import { CopyCode } from './FormattedText.js';
import { useKnownKeys } from '../../platform/taskKeys.js';
import { Link } from '@tanstack/react-router';
import { touchOnly } from '../../platform/pointer.js';

/**
 * Collaborating on a task (package P6): attachments, comments with mentions and reactions, episodes,
 * progression.
 */

interface Ctx {
  projectId: string;
  taskId: string;
  members: ProjectMemberDto[];
  isLead: boolean;
  taskTitle?: string;
  /** ADR 0215: Task is itself subtask – “as subtask” is not offered */
  isSubtask?: boolean;
}

/* ---------- Text with mentions ---------- */

const memberNames = (members: ProjectMemberDto[]) => new Map(members.map((m) => [m.userId, m.name]));

/** Saved text (`<@id>`) → input text (`@Name`) */
export function toEditable(body: string, members: ProjectMemberDto[]): string {
  const names = memberNames(members);
  return body.replace(/<@([A-Za-z0-9_-]{1,100})>/g, (m, id: string) => (names.has(id) ? `@${names.get(id)}` : m));
}

/** Resolve a project member mention such as `@Full Name` before saving. */
export function toBody(text: string, members: ProjectMemberDto[]): string {
  let out = text;
  for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`@${escaped}(?![\\p{L}\\p{N}])`, 'gu'), `<@${m.userId}>`);
  }
  return out;
}

export function RichText({ body, members }: { body: string; members: ProjectMemberDto[] }) {
  const names = memberNames(members);
  const parts = splitFences(body);
  // ADR 0367: ``` in plain text is shown as a code block with a copy button (inline elements so that it fits in any environment)
  if (parts.length === 1 && parts[0]!.kind === 'text') return <PlainRichText body={body} members={members} />;
  return <span className="break-words whitespace-pre-wrap">{parts.map((p, i) => {
    if (p.kind === 'text') return <PlainRichText key={i} body={p.text} members={members} />;
    const code = p.code.replace(/<@([A-Za-z0-9_-]{1,100})>/g, (_m, id: string) => `@${nameOr(names, id)}`);
    return <span key={i} className="code-fence has-code-copy" spellCheck={false}><CopyCode text={code} /><code>{code}</code></span>;
  })}</span>;
}

function PlainRichText({ body, members }: { body: string; members: ProjectMemberDto[] }) {
  const names = memberNames(members);
  const keys = useKnownKeys();
  return (
    <span className="break-words whitespace-pre-wrap">
      {splitText(body, keys).map((p, i) =>
        p.kind === 'text' ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === 'task' ? (
          // P25: Task Keys (course-42) as a link
          <Link key={i} to="/a/$key" params={{ key: p.key }} className="font-mono text-[0.95em] text-[var(--color-accent-text)] underline underline-offset-2">
            {p.key}
          </Link>
        ) : p.kind === 'mention' ? (
          <span key={i} className="rounded bg-orange-100 px-0.5 font-medium text-orange-900 dark:bg-orange-950 dark:text-orange-200">
            @{nameOr(names, p.userId)}
          </span>
        ) : (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" className="text-[var(--color-accent-text)] underline underline-offset-2">
            {p.href}
          </a>
        ),
      )}
    </span>
  );
}

/* ---------- Consequences ---------- */

export function FollowButton({ projectId, taskId }: { projectId: string; taskId: string }) {
  const q = useFollow(projectId, taskId);
  if (!q.data) return null;
  const on = q.data.following;
  return (
    <Button variant="ghost" aria-pressed={on} aria-label={t('follow.label', { n: q.data.count })} onClick={() => setFollow(projectId, taskId, !on)}>
      {on ? <Bell className="size-4" aria-hidden /> : <BellOff className="size-4" aria-hidden />}
      <span className="text-sm">{on ? t('follow.off') : t('follow.on')}</span>
    </Button>
  );
}

/* ---------- Annexes ---------- */

const AttachmentPreview = lazy(() => import('./AttachmentPreview.js').then(m => ({ default: m.AttachmentPreview })));

export function Attachments({ projectId, taskId, members, isLead }: Ctx) {
  const rights = useRights();
  const q = useAttachments(projectId, taskId);
  const uploads = useUploads(taskId);
  const me = useMe().data?.user.id;
  const input = useRef<HTMLInputElement>(null);
  const names = memberNames(members);
  const items = q.data?.items ?? [];
  const labels = attachmentLabels(items);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const shown = items.find(a => a.id === previewId);

  function remove(a: AttachmentDto) {
    const opId = newOpId();
    queryClient.setQueryData<{ items: AttachmentDto[] }>(keys.attachments(projectId, taskId), (old) => (old ? { items: old.items.filter((x) => x.id !== a.id) } : old));
    api.del(`/api/attachments/${a.id}`, { opId }).then(
      () =>
        toast(t('attach.deleted', { name: a.name }), {
          action: {
            label: t('common.undo'),
            run: () => void api.post<AttachmentDto>(`/api/attachments/${a.id}/restore`, { opId: newOpId() }).then((r) => upsertAttachment(projectId, r)),
          },
        }),
      (err: Error) => {
        upsertAttachment(projectId, a);
        toast(err.message, { kind: 'error' });
      },
    );
  }

  const regular: AttachmentDto[] = [];
  const drafts: AttachmentDto[] = [];
  for (const a of items) {
    const generated = a.uploaderId === null && a.mime === 'text/markdown' && /^werft-agent-[0-9a-f-]{36}\.md$/.test(a.name);
    (generated ? drafts : regular).push(a);
  }
  drafts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  function attachment(a: AttachmentDto, label = a.name) {
    const image = (INLINE_IMAGE_TYPES as readonly string[]).includes(a.mime);
    const mine = a.uploaderId === me;
    const position = labels.get(a.id);
    const actionName = position ? label + ' · ' + position : label;
    return (
      <li key={a.id} data-attachment-id={a.id} className="group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-zinc-50 dark:hover:bg-zinc-900">
        <button type="button" onClick={() => setPreviewId(a.id)} aria-label={t('attach.preview', { name: actionName })} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left">
        {image ? (
          <img src={imagePreviewUrl(`/api/attachments/${a.id}`, 320)} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border border-zinc-200 object-cover dark:border-zinc-800" />
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-md bg-zinc-100 text-zinc-500 dark:bg-zinc-800">
            <FileText className="size-5" aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{label}</span>
          {position && <span className="block text-xs font-medium">{position}</span>}
          <span className="block text-xs text-zinc-500">{t('attach.meta', { size: formatBytes(a.size), name: label === a.name ? nameOr(names, a.uploaderId) : formatWhen(a.createdAt) })}</span>
        </span>
        </button>
        <a href={`/api/attachments/${a.id}`} download={a.name} aria-label={t('attach.download', { name: actionName })} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <Download className="size-4" aria-hidden />
        </a>
        {(mine || isLead) && rights.remove && (
          <button type="button" onClick={() => remove(a)} aria-label={t('attach.delete', { name: actionName })} className="grid size-9 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <Trash2 className="size-4" aria-hidden />
          </button>
        )}
      </li>
    );
  }

  // Rule R2: without attachments, no empty heading – only the button (guests without “edit”: nothing)
  if (items.length === 0 && uploads.length === 0) {
    if (!rights.edit) return null;
    return (
      <div>
        <Button variant="ghost" title={t('attach.drop')} onClick={() => input.current?.click()}>
          <Paperclip className="size-4" aria-hidden /> {t('attach.add')}
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t('attach.add')}
          onChange={(e) => {
            if (e.target.files?.length) upload(projectId, taskId, [...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>
    );
  }

  return (
    <section aria-label={t('attach.title')} className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-medium">{t('attach.title')}</h3>
        {rights.edit && (
          <Button variant="ghost" onClick={() => input.current?.click()}>
            <Paperclip className="size-4" aria-hidden /> {t('attach.add')}
          </Button>
        )}
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t('attach.add')}
          onChange={(e) => {
            if (e.target.files?.length) upload(projectId, taskId, [...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>
      {labels.size > 0 && <p className="text-xs text-zinc-500">{t('attach.duplicates')}</p>}
      <ul className="space-y-1">
        {regular.map(a => attachment(a))}
        {drafts.length > 0 && (
          <li>
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-medium">{t('agents.files', { count: drafts.length })}</summary>
              <ul>{drafts.map((a, i) => attachment(a, t('agents.file', { n: drafts.length - i })))}</ul>
            </details>
          </li>
        )}
        {uploads.map((u) => (
          <li key={u.key} role="status" className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm">
            <span className="grid size-10 shrink-0 place-items-center rounded-md bg-zinc-100 text-zinc-500 dark:bg-zinc-800">
              <Paperclip className="size-5" aria-hidden />
            </span>
            {u.state === 'uploading' ? (
              <span className="min-w-0 flex-1">
                <span className="block truncate">{t('attach.uploading', { name: u.file.name, percent: u.percent })}</span>
                <span className="mt-1 block h-1 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-800">
                  <span className="block h-full bg-[var(--color-accent)] transition-[width]" style={{ width: `${u.percent}%` }} />
                </span>
              </span>
            ) : (
              <>
                <span className="min-w-0 flex-1 text-red-700 dark:text-red-400">{t('attach.failed', { name: u.file.name, message: u.error ?? '' })}</span>
                <button type="button" onClick={() => retry(u.key)} aria-label={t('attach.retry')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <RotateCcw className="size-4" aria-hidden />
                </button>
                <button type="button" onClick={() => dismiss(u.key)} aria-label={t('attach.dismiss')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <X className="size-4" aria-hidden />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {shown && <Suspense fallback={<p role="status">{t('common.loading')}</p>}><AttachmentPreview key={shown.id} attachment={shown} position={labels.get(shown.id)} onClose={() => setPreviewId(null)} /></Suspense>}
    </section>
  );
}

/* ---------- Comments ---------- */

const TaskComments = lazy(() => import('./TaskComments.js'));
export function Comments(p: Ctx & { completionVersion?: number | null }) {
  return <Suspense fallback={<p>{t('common.loading')}</p>}><TaskComments {...p} /></Suspense>;
}

export function MentionArea(p: {
  value: string;
  /** Rows of the field (standard 3) */
  rows?: number;
  /** Chat: Enter sends, Shift+Enter makes a new line */
  enterSends?: boolean;
  className?: string;
  onChange: (v: string) => void;
  members: ProjectMemberDto[];
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmit: () => void;
  onEscape?: () => void;
  onFiles?: (files: File[]) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<{ q: string; start: number } | null>(null);
  const [sel, setSel] = useState(0);
  // The first or last name of the person who is seeking the name is the first.
  const matches = useMemo(() => {
    if (!query) return [];
    const q = query.q.toLocaleLowerCase(locale);
    return p.members
      .filter((m) => m.name.toLocaleLowerCase(locale).split(/\s+/).some((w) => w.startsWith(q)))
      .sort((a, b) => Number(!a.name.toLocaleLowerCase(locale).startsWith(q)) - Number(!b.name.toLocaleLowerCase(locale).startsWith(q)))
      .slice(0, 6);
  }, [query, p.members]);
  // Set cursor immediately after inserting a mention (before the next keystroke)
  const caretTarget = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caretTarget.current !== null && ref.current) {
      ref.current.setSelectionRange(caretTarget.current, caretTarget.current);
      caretTarget.current = null;
    }
  }, [p.value]);

  function detect(value: string, caret: number) {
    const m = /(^|\s)@([\p{L}\p{N}_-]{0,30})$/u.exec(value.slice(0, caret));
    setQuery(m ? { q: m[2]!, start: caret - m[2]!.length - 1 } : null);
    setSel(0);
  }

  function pick(m: ProjectMemberDto) {
    if (!query || !ref.current) return;
    const caret = ref.current.selectionStart;
    const next = `${p.value.slice(0, query.start)}@${m.name} ${p.value.slice(caret)}`;
    caretTarget.current = query.start + m.name.length + 2;
    p.onChange(next);
    setQuery(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(matches[sel]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setQuery(null);
        return;
      }
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (p.enterSends && !e.shiftKey && !e.nativeEvent.isComposing))) {
      e.preventDefault();
      p.onSubmit();
    } else if (e.key === 'Escape' && p.onEscape) {
      e.preventDefault();
      p.onEscape();
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files];
    if (files.length && p.onFiles) {
      e.preventDefault();
      p.onFiles(files);
    }
  }

  return (
    <div className="relative">
      <textarea
        ref={ref}
        value={p.value}
        rows={p.rows ?? 3}
        maxLength={COMMENT_MAX}
        aria-label={p.label}
        placeholder={p.placeholder}
        autoFocus={p.autoFocus}
        onChange={(e) => {
          p.onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        className={p.className ?? 'w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900'}
      />
      {matches.length > 0 && (
        <ul role="listbox" aria-label={t('comment.mentions')} className="absolute bottom-full left-2 z-10 mb-1 w-64 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
          {matches.map((m, i) => (
            <li
              key={m.userId}
              role="option"
              aria-selected={i === sel}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
              className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm aria-selected:bg-zinc-100 dark:aria-selected:bg-zinc-800"
            >
              <Avatar name={m.name} image={m.image} />
              {m.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- History ---------- */

export function ActivityList({
  projectId,
  taskId,
  members,
  onOpenTask,
  limit,
  area,
}: {
  projectId: string;
  taskId?: string;
  members: ProjectMemberDto[];
  onOpenTask?: (id: string) => void;
  /** Only the latest n entries (project overview), without “Load older” */
  limit?: number;
  /** Audit 0.36 F01: contents of the selected area only */
  area?: string;
}) {
  const q = useActivity(projectId, taskId, true, area);
  const all = q.data?.pages.flatMap((p) => p.items) ?? [];
  const items = limit ? all.slice(0, limit) : all;
  const names = memberNames(members);
  const snapshot = useProjectSnapshot(projectId, false).data;
  if (snapshot && snapshot.project.role !== 'guest') {
    for (const former of snapshot.formerMembers) if (!names.has(former.userId)) names.set(former.userId, former.name);
  }
  if (q.isPending)
    return (
      <Loading>
        <ListSkeleton withInput={false} rows={Math.min(limit ?? 5, 5)} compact />
      </Loading>
    );
  if (!items.length) return <p className="text-sm text-zinc-500">{t('activity.empty')}</p>;
  return (
    <div className="space-y-2">
      <ol className="space-y-2">
        {items.map((a) => (
          <li key={a.seq} className="flex gap-2 text-sm">
            <Avatar name={a.actorName ?? '?'} image={members.find(m => m.userId === a.actorId)?.image} />
            <div className="min-w-0 flex-1">
              <Line onClick={onOpenTask && a.meta.taskId && a.meta.action !== 'archived' ? () => onOpenTask(a.meta.taskId!) : undefined}>{activityText(a, names)}</Line>
              {a.meta.excerpt && <span className="block truncate text-xs text-zinc-500">{a.meta.excerpt}</span>}
              <span className="block text-xs text-zinc-500">{formatWhen(a.createdAt)}</span>
            </div>
          </li>
        ))}
      </ol>
      {q.hasNextPage && !limit && (
        <Button variant="ghost" onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>
          {t('activity.more')}
        </Button>
      )}
    </div>
  );
}

function Line({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
  return onClick ? (
    <button type="button" onClick={onClick} className="min-h-8 py-1 text-left hover:underline">
      {children}
    </button>
  ) : (
    <span>{children}</span>
  );
}
