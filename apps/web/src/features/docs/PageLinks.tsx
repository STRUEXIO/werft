import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { NodeViewWrapper, type Editor, type NodeViewProps } from '@tiptap/react';
import { FileSymlink, FileText } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { usePages, usePageTrash } from '../../platform/queries.js';
import { Sheet } from '../../ui/Sheet.js';
import { Input } from '../../ui/ui.js';

/**
 * ADR 0136: Seitenverweise mit stabiler ID. Die Ansicht holt Titel und Zustand mit den Rechten der betrachtenden
 * Person: umbenannt/verschoben → aktueller Titel, im Papierkorb → Hinweis, nicht sichtbar → neutral ohne Titel.
 */
export function PageLinkView({ node, selected, projectId }: NodeViewProps & { projectId: string }) {
  const pageId = node.attrs.pageId as string | null;
  const pages = usePages(projectId).data?.items;
  const trash = usePageTrash(projectId, !!pages).data?.items;
  const page = pages?.find((p) => p.id === pageId);
  const gone = !page && trash?.find((p) => p.id === pageId);
  const cls = `rounded px-1 font-medium ${selected ? 'ring-2 ring-[var(--color-accent)]' : ''}`;
  return (
    <NodeViewWrapper as="span" className="werft-page-link" data-page-link={pageId ?? ''} data-page-link-state={page ? 'ok' : gone ? 'trash' : pages ? 'gone' : 'loading'} contentEditable={false}>
      {page ? (
        <Link to="/p/$projectId/notizen" params={{ projectId }} search={{ seite: page.id }} className={`${cls} text-[var(--color-accent-text)] underline decoration-dotted underline-offset-2`}>
          <FileText className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />
          {page.title || t('docs.untitled')}
        </Link>
      ) : gone ? (
        <span className={`${cls} text-zinc-500 line-through`} title={t('pagelink.trash')}>
          {gone.title} <span className="no-underline">({t('pagelink.trashShort')})</span>
        </span>
      ) : (
        <span className={`${cls} text-zinc-500 italic`}>{pages ? t('pagelink.gone') : '…'}</span>
      )}
    </NodeViewWrapper>
  );
}

/** Werkzeugleiste: „Seite verlinken“ – Auswahl im Seitenbaum statt kopierter Adresse */
export function PageLinkButton({ editor, projectId, pageId }: { editor: Editor; projectId: string; pageId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={t('pagelink.insert')} title={t('pagelink.insert')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" data-page-link-button="">
        <FileSymlink className="size-4" aria-hidden />
      </button>
      {open && (
        <PagePicker
          projectId={projectId}
          exclude={pageId}
          onPick={(id) => {
            editor.chain().focus().insertContent([{ type: 'werftPageLink', attrs: { pageId: id } }, { type: 'text', text: ' ' }]).run();
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function PagePicker({ projectId, exclude, onPick, onClose, title }: { projectId: string; exclude?: string; onPick: (id: string) => void; onClose: () => void; title?: string }) {
  const pages = usePages(projectId).data?.items ?? [];
  const [q, setQ] = useState('');
  const byId = new Map(pages.map((p) => [p.id, p]));
  const path = (id: string) => {
    const out: string[] = [];
    let cur = byId.get(id)?.parentId ?? null;
    while (cur && out.length < 10) {
      const p = byId.get(cur);
      if (!p) break;
      out.unshift(p.title);
      cur = p.parentId;
    }
    return out.join(' › ');
  };
  const needle = q.trim().toLowerCase();
  const shown = pages.filter((p) => p.id !== exclude && (!needle || p.title.toLowerCase().includes(needle))).slice(0, 50);
  return (
    <Sheet open onClose={onClose} title={title ?? t('pagelink.insert')}>
      <div className="space-y-3" data-page-picker="">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('pagelink.search')} aria-label={t('pagelink.search')} />
        <ul>
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p.id)} className="flex min-h-11 w-full flex-col justify-center rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-pick-page={p.title}>
                <span className="truncate font-medium">{p.title || t('docs.untitled')}</span>
                {path(p.id) && <span className="truncate text-xs text-zinc-500">{path(p.id)}</span>}
              </button>
            </li>
          ))}
          {!shown.length && <li className="text-sm text-zinc-500">{t('palette.empty')}</li>}
        </ul>
      </div>
    </Sheet>
  );
}
