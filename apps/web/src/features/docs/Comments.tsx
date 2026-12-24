import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Check, MessageSquareReply, MoreHorizontal, RotateCcw, X } from 'lucide-react';
import { COMMENT_MAX, descriptionText, serializeDescription, type DescriptionNode } from '@werft/domain';
import { DescriptionEditor } from '../project/DescriptionEditor.js';
import { FormattedText } from '../project/FormattedText.js';
import { commentDocument, commentDraft } from '../project/commentDocuments.js';
import type { PageCommentDto, ProjectMemberDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { applyPageCommentOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { usePageComments } from '../../platform/queries.js';
import { useDraftText } from '../../platform/drafts.js';
import { outbox } from '../../platform/sync.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Button } from '../../ui/ui.js';
import { RichText } from '../project/Collab.js';
import { Avatar } from '../project/Pickers.js';
import { addPageComment, editPageComment, removePageComment, resolveThread } from './docActions.js';
import { removeThreadMark, threadOrder } from './PageEditor.js';
import { nameOr } from '../../platform/names.js';

/**
 * Kommentare an Textstellen (Paket P12). Ein Thread hängt an einer markierten Stelle im Text; Antworten,
 * Erledigen (alle) und Wieder öffnen. Jeder Kommentar gehört seiner Person – bearbeiten nur sie selbst, löschen
 * sie selbst oder die Projektleitung. @Name erwähnt jemanden (Benachrichtigung).
 */

function usePageCommentList(projectId: string, pageId: string) {
  const q = usePageComments(projectId, pageId);
  const pending = useOutboxEntries(outbox, projectId);
  const items = useMemo(() => applyPageCommentOverlays(q.data?.items ?? [], pending, pageId), [q.data, pending, pageId]);
  return { items, loading: !q.data };
}

/** Hervorhebung im Text: nur offene Threads, der gewählte stärker (Erledigtes stört den Lesefluss nicht) */
export function useThreadStyles(projectId: string, pageId: string, active: string | null) {
  const { items } = usePageCommentList(projectId, pageId);
  const css = useMemo(() => {
    const ok = (id: string) => /^[0-9a-f-]{36}$/.test(id);
    const open = items.filter((c) => c.id === c.threadId && !c.resolvedAt && ok(c.id)).map((c) => `.werft-doc .werft-comment[data-thread-id="${c.id}"]`);
    const parts: string[] = [];
    if (open.length) parts.push(`${open.join(',')}{background:var(--werft-comment-bg);border-bottom:2px solid var(--werft-comment-line);cursor:pointer}`);
    if (active && ok(active)) parts.push(`.werft-doc .werft-comment[data-thread-id="${active}"]{background:var(--werft-comment-active)}`);
    return parts.join('\n');
  }, [items, active]);
  return css ? <style>{css}</style> : null;
}

export function CommentsPanel({
  projectId,
  pageId,
  members,
  meId,
  isLead,
  editor,
  active,
  onActive,
  draft,
  onDraftDone,
  onClose,
}: {
  projectId: string;
  pageId: string;
  members: ProjectMemberDto[];
  meId: string;
  isLead: boolean;
  editor: Editor | null;
  active: string | null;
  onActive: (id: string | null) => void;
  draft: { id: string; quote: string } | null;
  /** true = abgeschickt, false = verworfen (Markierung wieder entfernen) */
  onDraftDone: (sent: boolean) => void;
  onClose: () => void;
}) {
  const rights = useRights();
  const { items, loading } = usePageCommentList(projectId, pageId);
  const [showDone, setShowDone] = useState(false);
  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);
  const threads = useMemo(() => {
    const roots = items.filter((c) => c.id === c.threadId);
    const order = editor ? threadOrder(editor) : [];
    const rank = (id: string) => {
      const i = order.indexOf(id);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    return roots
      .sort((a, b) => rank(a.id) - rank(b.id) || a.createdAt.localeCompare(b.createdAt))
      .map((root) => ({ root, replies: items.filter((c) => c.threadId === root.id && c.id !== root.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) }));
  }, [items, editor]);
  const open = threads.filter((x) => !x.root.resolvedAt);
  const done = threads.filter((x) => x.root.resolvedAt);
  const shown = showDone ? threads : open;

  // Gewählten Thread in der Leiste sichtbar machen
  useEffect(() => {
    if (!active) return;
    document.getElementById(`thread-${active}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active]);

  const jump = (id: string) => {
    onActive(id);
    document.querySelector(`.werft-doc [data-thread-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  return (
    <div className="space-y-3">
      <div className="hidden items-center gap-2 lg:flex">
        <h2 className="flex-1 text-sm font-medium">{t('docs.comments')}</h2>
        <button type="button" onClick={onClose} aria-label={t('common.close')} className="grid size-9 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {draft && rights.comment && (
        <div className="rounded-xl border border-[var(--color-accent)] p-3">
          {draft.quote && <blockquote className="mb-2 line-clamp-3 border-l-2 border-amber-400 pl-2 text-xs text-zinc-500">{draft.quote}</blockquote>}
          <Composer
            projectId={projectId}
            pageId={pageId}
            members={members}
            autoFocus
            placeholder={t('docs.commentPlaceholder')}
            onSend={(body, doc) => {
              addPageComment(projectId, pageId, meId, body, { id: draft.id, quote: draft.quote, doc });
              onDraftDone(true);
            }}
            onCancel={() => onDraftDone(false)}
          />
        </div>
      )}
      {loading && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
      {!loading && !threads.length && !draft && <p className="text-sm text-zinc-500">{t('docs.noComments')}</p>}
      <ol className="space-y-3">
        {shown.map(({ root, replies }) => (
          <li
            key={root.id}
            id={`thread-${root.id}`}
            className={`rounded-xl border p-3 ${active === root.id ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'} ${root.resolvedAt ? 'opacity-70' : ''}`}
          >
            {root.quote && (
              <button type="button" onClick={() => jump(root.id)} className="mb-2 block w-full text-left">
                <blockquote className="line-clamp-2 border-l-2 border-amber-400 pl-2 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">{root.quote}</blockquote>
              </button>
            )}
            <ol className="space-y-2">
              {[root, ...replies].map((c) => (
                <CommentLine key={c.id} c={c} all={items} projectId={projectId} members={members} names={names} meId={meId} isLead={isLead} editor={editor} />
              ))}
            </ol>
            {root.resolvedAt ? (
              <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                <span className="flex-1">{t('docs.resolvedBy', { name: nameOr(names, root.resolvedBy) })}</span>
                {rights.comment && (
                  <Button variant="ghost" onClick={() => resolveThread(projectId, root, meId, false)}>
                    <RotateCcw className="size-4" aria-hidden /> {t('docs.reopen')}
                  </Button>
                )}
              </div>
            ) : (
              rights.comment && <div className="mt-2 space-y-2">
                <Reply projectId={projectId} pageId={pageId} meId={meId} members={members} root={root} />
                {root.version > 0 && (
                  <Button variant="ghost" onClick={() => (resolveThread(projectId, root, meId, true), onActive(null))}>
                    <Check className="size-4" aria-hidden /> {t('docs.resolve')}
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {done.length > 0 && (
        <Button variant="ghost" onClick={() => setShowDone((x) => !x)}>
          {showDone ? t('docs.hideResolved') : t('docs.showResolved', { n: done.length })}
        </Button>
      )}
    </div>
  );
}

function CommentLine({
  c,
  all,
  projectId,
  members,
  names,
  meId,
  isLead,
  editor,
}: {
  c: PageCommentDto;
  all: PageCommentDto[];
  projectId: string;
  members: ProjectMemberDto[];
  names: Map<string, string>;
  meId: string;
  isLead: boolean;
  editor: Editor | null;
}) {
  const rights = useRights();
  const [editing, setEditing] = useState(false);
  const pending = c.version === 0;
  const name = nameOr(names, c.authorId);
  const mine = c.authorId === meId;
  return (
    <li className={`flex gap-2 ${pending ? 'opacity-60' : ''}`}>
      <Avatar name={name} image={members.find(m => m.userId === c.authorId)?.image} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium">{name}</span>
          <span className="shrink-0 text-xs text-zinc-500">
            {pending ? t('comment.pending') : formatWhen(c.createdAt)}
            {c.editedAt && ` · ${t('comment.edited')}`}
          </span>
          <span className="flex-1" />
          {!pending && ((mine && rights.comment) || ((mine || isLead) && rights.remove)) && (
            <Menu small label={t('comment.menu', { name })} trigger={<MoreHorizontal className="size-4 text-zinc-400" aria-hidden />}>
              {mine && <MenuItem onSelect={() => setEditing(true)}>{t('comment.edit')}</MenuItem>}
              {rights.remove && (
                <MenuItem
                  danger
                  onSelect={() => {
                    if (c.id === c.threadId && editor) removeThreadMark(editor, c.id);
                    removePageComment(projectId, c, all);
                  }}
                >
                  {c.id === c.threadId ? t('docs.deleteThread') : t('comment.delete')}
                </MenuItem>
              )}
            </Menu>
          )}
        </div>
        {editing ? (
          <Composer
            projectId={projectId}
            pageId={c.pageId}
            members={members}
            initial={c.bodyDoc ?? commentDocument(c.body)}
            autoFocus
            onSend={(body, doc) => {
              if (serializeDescription(doc) !== serializeDescription(c.bodyDoc ?? commentDocument(c.body))) editPageComment(projectId, c, body, doc);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <div className="text-sm" data-page-comment-body="">
            {c.bodyDoc ? <FormattedText doc={c.bodyDoc} members={members} /> : <RichText body={c.body} members={members} />}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * ADR 0230: Eingabe wie bei Aufgabenkommentaren – derselbe Editor mit Formatierung, Links, Listen, @Erwähnungen und
 * #Aufgaben (ohne Bilder). Strg/⌘+Enter sendet. Antworten behalten einen Entwurf (Neuladen, Verbindungsabbruch).
 */
function Composer({
  projectId,
  pageId,
  members,
  onSend,
  onCancel,
  placeholder,
  initial,
  autoFocus,
  draftKey,
}: {
  projectId: string;
  pageId: string;
  draftKey?: string;
  members: ProjectMemberDto[];
  onSend: (body: string, doc: DescriptionNode) => void;
  onCancel?: () => void;
  placeholder?: string;
  initial?: DescriptionNode;
  autoFocus?: boolean;
}) {
  const [dv, setDv] = useDraftText(draftKey ?? 'pagecomment:none');
  const [lv, setLv] = useState(() => (initial ? commentDraft(initial) : ''));
  const v = draftKey ? dv : lv;
  const setV = draftKey ? setDv : setLv;
  const doc = commentDocument(v);
  const body = descriptionText(doc).trim();
  const box = useRef<HTMLDivElement>(null);
  // Der Editor entsteht erst nach dem ersten Zeichnen – so lange (höchstens ~1 s) warten, dann fokussieren. Sonst ginge
  // auf langsamen Geräten das erste Tippen ins Leere (0.224.1).
  useEffect(() => {
    if (!autoFocus) return;
    let frame = 0;
    let tries = 0;
    const tryFocus = () => {
      const el = box.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      if (el) el.focus();
      else if (tries++ < 60) frame = requestAnimationFrame(tryFocus);
    };
    frame = requestAnimationFrame(tryFocus);
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const send = () => {
    if (!body || body.length > COMMENT_MAX) return;
    onSend(body, doc);
    setV('');
  };
  return (
    <div
      ref={box}
      className="space-y-2"
      data-page-comment-composer=""
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onCancel && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <DescriptionEditor
        task={{ id: `pagecomment-${pageId}`, projectId }}
        images={false}
        members={members}
        editable
        label={placeholder}
        hint={t('comment.richHint')}
        value={serializeDescription(doc)}
        onChange={(value) => setV(commentDraft(JSON.parse(value)))}
        onBlur={() => {}}
        onSubmit={send}
      />
      {body.length > COMMENT_MAX && <p role="alert" className="text-sm text-red-600">{t('comment.tooLong')}</p>}
      {(body || onCancel) && (
        <div className="flex gap-2">
          <Button type="button" variant="primary" disabled={!body || body.length > COMMENT_MAX} onClick={send}>
            {t('comment.send')}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Antwort: erst „Antworten“, dann der Editor – die Leiste bleibt ruhig; mit Entwurf gleich offen */
function Reply({ projectId, pageId, meId, members, root }: { projectId: string; pageId: string; meId: string; members: ProjectMemberDto[]; root: PageCommentDto }) {
  const key = `pagecomment:${root.id}`;
  const [draft] = useDraftText(key);
  const [open, setOpen] = useState(false);
  if (!open && !draft)
    return (
      <Button variant="ghost" onClick={() => setOpen(true)} data-page-comment-reply="">
        <MessageSquareReply className="size-4" aria-hidden /> {t('docs.replyOpen')}
      </Button>
    );
  return (
    <Composer
      projectId={projectId}
      pageId={pageId}
      members={members}
      placeholder={t('docs.reply')}
      autoFocus={open}
      draftKey={key}
      onSend={(body, doc) => (addPageComment(projectId, pageId, meId, body, { threadId: root.id, doc }), setOpen(false))}
      onCancel={() => setOpen(false)}
    />
  );
}
