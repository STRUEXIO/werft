import '../../i18n/deLazy.js';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getMarkRange } from '@tiptap/core';
import { useEditorState, type Editor } from '@tiptap/react';
import { ExternalLink, Unlink } from 'lucide-react';
import { t } from '../../i18n/index.js';

/** Linkaktionen bleiben an der Textstelle, auch in langen, gescrollten Notizen. */
export function LinkPopover({ editor, onOpen, preview }: { editor: Editor; onOpen: (href: string) => void; preview: (href: string) => ReactNode }) {
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLAnchorElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinned = useRef(false);
  const show = (a: HTMLAnchorElement | null) => {
    clearTimeout(timer.current);
    active.current = a;
    setAnchor(a);
  };

  useEffect(() => {
    const dom = editor.view.dom;
    const linkAt = (target: EventTarget | null) => {
      const a = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
      // Atomare Seitenlinks/Medien haben ihre eigenen Aktionen.
      const nonEditable = a?.closest('[contenteditable="false"]');
      return a && dom.contains(a) && (!nonEditable || nonEditable === dom) ? a : null;
    };
    const leave = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (!pinned.current && !panel.current?.matches(':hover') && !panel.current?.contains(document.activeElement)) show(null);
      }, 250);
    };
    const over = (e: MouseEvent) => {
      const a = linkAt(e.target);
      if (!a) return leave();
      clearTimeout(timer.current);
      if (a !== active.current) timer.current = setTimeout(() => { pinned.current = false; show(a); }, 350);
    };
    const click = (e: MouseEvent) => {
      const a = linkAt(e.target);
      if (!a || (editor.isEditable && !editor.state.selection.empty)) return;
      e.preventDefault();
      pinned.current = true;
      show(a);
    };
    const selection = () => {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const a = editor.state.selection.empty ? linkAt(node instanceof Element ? node : node?.parentElement ?? null) : null;
      pinned.current = !!a;
      show(a);
    };
    const outside = (e: PointerEvent) => {
      if (panel.current?.contains(e.target as Node)) return;
      if (linkAt(e.target) !== active.current || !active.current) show(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !active.current) return;
      // A background editor must not consume Escape intended for the task opened above it.
      const top = [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')].at(-1);
      if (top && !top.contains(dom)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (panel.current?.contains(document.activeElement)) editor.view.focus();
        show(null);
      } else if (e.key === 'Tab' && !e.shiftKey && dom.contains(document.activeElement)) {
        e.preventDefault();
        pinned.current = true;
        panel.current?.querySelector('button')?.focus();
      }
    };
    const change = () => show(null);
    dom.addEventListener('mouseover', over);
    dom.addEventListener('mouseleave', leave);
    dom.addEventListener('click', click);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    editor.on('selectionUpdate', selection);
    editor.on('update', change);
    return () => {
      clearTimeout(timer.current);
      dom.removeEventListener('mouseover', over);
      dom.removeEventListener('mouseleave', leave);
      dom.removeEventListener('click', click);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
      editor.off('selectionUpdate', selection);
      editor.off('update', change);
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (!anchor || !panel.current) return;
    const update = () => {
      if (!anchor.isConnected) return show(null);
      const r = anchor.getBoundingClientRect();
      const box = panel.current!.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const width = viewport?.width ?? innerWidth;
      const height = viewport?.height ?? innerHeight;
      if (r.bottom < top || r.top > top + height) {
        // Ein anderes, gerade unter den Zeiger gescrolltes Ziel darf seinen Hover-Timer behalten.
        active.current = null;
        setAnchor(null);
        return;
      }
      setPosition({
        left: Math.max(left + 8, Math.min(left + width - box.width - 8, r.left)),
        top: Math.max(top + 8, r.bottom + box.height + 8 <= top + height ? r.bottom + 6 : r.top - box.height - 6),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel.current);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, [anchor]);

  if (!anchor) return null;
  const href = anchor.getAttribute('href') ?? '';
  const button = 'flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800';
  return createPortal(
    <div ref={panel} role="group" aria-label={t('docs.linkActions')} data-hover-preview=""
      style={{ position: 'fixed', ...position }}
      className="z-50 w-80 max-w-[calc(100vw-16px)] rounded-lg border border-zinc-200 bg-white p-2 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => { if (!pinned.current && !panel.current?.contains(document.activeElement)) show(null); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) show(null); }}>
      <div className="break-words px-2 py-1 text-sm">{preview(href)}</div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className={button} onClick={() => { show(null); onOpen(href); }}>
          <ExternalLink className="size-4" aria-hidden /> {t('docs.linkOpen')}
        </button>
        {editable && <button type="button" className={button} onClick={() => {
          // Die angezeigte Verknüpfung entfernen, nicht die zufällige Cursorposition.
          if (!editor.isEditable || !anchor.isConnected) return show(null);
          const pos = editor.view.posAtDOM(anchor, 0);
          const range = getMarkRange(editor.state.doc.resolve(pos), editor.schema.marks.link!, { href });
          show(null);
          if (range) {
            editor.chain().setTextSelection(range).unsetLink().run();
            editor.view.focus();
          }
        }}><Unlink className="size-4" aria-hidden /> {t('docs.linkRemove')}</button>}
      </div>
    </div>, document.body,
  );
}
