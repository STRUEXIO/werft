import '../../i18n/deLazy.js';
import { copyText } from '../../platform/clipboard.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { Link2, X } from 'lucide-react';
import { t, locale } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';

export type NotePanel = 'outline' | 'comments' | 'material' | null;

/** Persönliche Ansicht je Konto und Projekt, ohne Änderungen am gemeinsamen Dokument. */
export function useNotePanel(userId: string, projectId: string) {
  const key = `werft.docs.panel:${userId}:${projectId}`;
  const read = (): NotePanel => {
    try {
      const value = userId && localStorage.getItem(key);
      return value === 'outline' || value === 'comments' || value === 'material' ? value : null;
    } catch { return null; }
  };
  const [state, setState] = useState(() => ({ key, panel: read() }));
  if (state.key !== key) setState({ key, panel: read() });
  const change = useCallback((panel: NotePanel) => {
    setState({ key, panel });
    try {
      if (userId) localStorage.setItem(key, panel ?? 'closed');
    } catch { /* Ohne Browserspeicher bleibt die Ansicht für diese Sitzung erhalten. */ }
  }, [key, userId]);
  return [state.panel, change] as const;
}

/** Die verfügbare Schreibfläche entscheidet, nicht die gesamte Fensterbreite. */
export function useWidePage() {
  const [wide, setWide] = useState<boolean | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const on = () => setWide(el.clientWidth >= 896);
    const observer = new ResizeObserver(on);
    observer.observe(el);
    on();
    return () => observer.disconnect();
  }, []);
  return [ref, wide] as const;
}

const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'abschnitt';
type Heading = { level: number; text: string; slug: string; pos: number };

/** Abschnittslinks funktionieren auch bei geschlossener Leiste. */
export function useNoteOutline(editor: Editor | null, pageId: string) {
  const [heads, setHeads] = useState<Heading[]>([]);
  const handledHash = useRef('');
  useEffect(() => { handledHash.current = ''; }, [editor, pageId]);
  useEffect(() => {
    if (!editor) { setHeads([]); return; }
    const read = () => {
      const out: Heading[] = [];
      const seen = new Map<string, number>();
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name !== 'heading') return true;
        const text = n.textContent.trim();
        if (!text) return false;
        const base = slugOf(text);
        const k = (seen.get(base) ?? 0) + 1;
        seen.set(base, k);
        out.push({ level: Number(n.attrs.level) || 1, text, slug: k > 1 ? `${base}-${k}` : base, pos });
        return false;
      });
      setHeads(prev => JSON.stringify(prev) === JSON.stringify(out) ? prev : out);
    };
    read();
    editor.on('update', read);
    return () => void editor.off('update', read);
  }, [editor]);
  const jump = useCallback((heading: Heading, smooth = true) => {
    if (!editor || editor.isDestroyed) return;
    // Dokumentposition statt Listenindex: leere Überschriften verschieben sonst das Sprungziel.
    const el = editor.view.nodeDOM(heading.pos);
    if (!(el instanceof HTMLElement)) return;
    handledHash.current = `${pageId}:${window.location.hash}`;
    // Keine DOM-Attribute an ProseMirror-Knoten ändern: dessen Observer würde den Knoten neu aufbauen.
    editor.commands.setTextSelection(heading.pos + 1);
    editor.view.focus();
    el.scrollIntoView({ behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant', block: 'start' });
  }, [editor, pageId]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fromHash = () => {
      if (handledHash.current === `${pageId}:${window.location.hash}`) return;
      let hash: string;
      try { hash = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
      const head = heads.find(h => h.slug === hash);
      if (head) { clearTimeout(timer); timer = setTimeout(() => jump(head, false), 50); return; }
      // 0.292 (ADR 0298): jump mark at a text passage (`#m-…`)
      if (hash.startsWith('m-') && editor && !editor.isDestroyed) {
        const id = hash.slice(2);
        let pos = -1;
        let end = -1;
        editor.state.doc.descendants((n, p) => {
          if (n.isText && n.marks.some(m => m.type.name === 'anchor' && m.attrs.id === id)) {
            if (pos < 0) pos = p;
            end = p + n.nodeSize;
          }
          return true;
        });
        if (pos < 0) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (editor.isDestroyed) return;
          handledHash.current = `${pageId}:${window.location.hash}`;
          // the marked passage is selected (visible), no DOM changes on ProseMirror nodes
          editor.commands.setTextSelection({ from: pos, to: end });
          editor.view.focus();
          editor.view.dom.querySelector(`[data-anchor="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'instant', block: 'center' });
        }, 50);
      }
    };
    const changed = () => { handledHash.current = ''; fromHash(); };
    fromHash();
    window.addEventListener('hashchange', changed);
    return () => { clearTimeout(timer); window.removeEventListener('hashchange', changed); };
  }, [editor, pageId, heads, jump]);
  const copy = async (slug: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('seite', pageId);
    url.hash = slug;
    if (await copyText(url.toString())) toast(t('docs.sectionCopied'));
    else toast(t('error.generic'), { kind: 'error' });
  };
  return { heads, jump, copy };
}

function Outline({ outline, onNavigate }: { outline: ReturnType<typeof useNoteOutline>; onNavigate: (run: () => void) => void }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase(locale);
  const visible = outline.heads.filter(h => h.text.toLocaleLowerCase(locale).includes(query));
  return <div className="flex min-h-0 flex-1 flex-col gap-3 text-sm" data-outline="">
    <Input type="search" value={search} onChange={e => setSearch(e.target.value)} aria-label={t('docs.outlineSearch')} placeholder={t('docs.outlineSearch')} />
    <span className="text-xs text-zinc-500" data-outline-count={outline.heads.length}>{t('docs.tocCount', { n: outline.heads.length })}</span>
    <nav aria-label={t('docs.toc')} className="min-h-0 overflow-y-auto overscroll-contain">
      {!visible.length && <p className="py-3 text-zinc-500">{t(outline.heads.length ? 'docs.outlineNoMatch' : 'docs.outlineEmpty')}</p>}
      <ol className="space-y-0.5">
        {visible.map(h => <li key={h.slug} className="group flex items-start gap-1" style={{ paddingLeft: (h.level - 1) * 12 }}>
          <a href={`#${h.slug}`} onClick={e => {
            e.preventDefault();
            history.replaceState(history.state, '', `#${h.slug}`);
            onNavigate(() => outline.jump(h));
          }} className="flex min-h-11 min-w-0 flex-1 items-center rounded-lg px-2 py-2 break-words [overflow-wrap:anywhere] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-outline-item={h.slug}>{h.text}</a>
          <button type="button" onClick={() => void outline.copy(h.slug)} aria-label={`${t('docs.sectionLink')}: ${h.text}`} className="grid size-11 shrink-0 place-items-center rounded text-zinc-400 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus:opacity-100 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <Link2 className="size-3.5" aria-hidden />
          </button>
        </li>)}
      </ol>
    </nav>
  </div>;
}

/** Ein Platz für Inhalt oder Kommentare; mobil ein Fenster mit Rückkehr zum gewählten Abschnitt. */
export function NoteSidebar({ panel, wide, onChange, outline, comments, material, onClose }: {
  panel: NotePanel; wide: boolean | null; onChange: (panel: NotePanel) => void;
  outline: ReturnType<typeof useNoteOutline>; comments: ReactNode;
  /** ADR 0226: Reiter „Material“ – bekommt denselben Weg „erst Fenster schließen, dann springen“ */
  material: (onNavigate: (run: () => void) => void) => ReactNode;
  onClose: () => void;
}) {
  const pendingJump = useRef<(() => void) | null>(null);
  const title = t(panel === 'comments' ? 'docs.comments' : panel === 'material' ? 'noteSide.material' : 'docs.outlineTitle');
  const navigate = (run: () => void) => {
    if (wide) run();
    else { pendingJump.current = run; onChange(null); }
  };
  const content = panel === 'comments' ? comments : panel === 'material' ? material(navigate) : <Outline outline={outline} onNavigate={navigate} />;
  return <>
    {wide && panel && <aside aria-label={title} data-note-sidebar="" className="min-w-0 self-stretch rounded-xl border border-zinc-200 bg-zinc-100 p-3 dark:border-zinc-800 dark:bg-zinc-900">
      <div data-note-sidebar-content="" className="sheet-surface sticky flex flex-col" style={{ top: 'calc(var(--shell-header-height, 64px) + 16px)', maxHeight: 'calc(100dvh - var(--shell-header-height, 64px) - 32px)' }}>
        {(panel === 'outline' || panel === 'material') && <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 text-sm font-medium">{title}</h2>
          <Button variant="ghost" aria-label={t('common.close')} onClick={onClose}><X className="size-4" aria-hidden /></Button>
        </div>}
        {panel === 'comments' ? <div className="min-h-0 overflow-y-auto">{content}</div> : content}
      </div>
    </aside>}
    <Sheet open={wide === false && !!panel} onClose={onClose} title={title} onCloseAutoFocus={e => {
      if (!pendingJump.current) return;
      e.preventDefault();
      const run = pendingJump.current;
      pendingJump.current = null;
      run();
    }}>{content}</Sheet>
  </>;
}
