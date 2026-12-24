import React, { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PageDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { PageTreeDrag, PageDragRow } from '../src/features/docs/PageTreeDrag.js';
import '../src/index.css';
const initial = [
  { id: 'a', title: 'Besprechungen', parentId: null, position: 'a0' },
  { id: 'b', title: 'Projektwissen', parentId: null, position: 'a1' },
  { id: 'c', title: 'Neue Notiz', parentId: null, position: 'a2' },
  { id: 'child', title: 'Wöchentliches Treffen', parentId: 'a', position: 'a0' },
  { id: 'grandchild', title: 'Vorbereitung', parentId: 'child', position: 'a0' },
].map(p => ({ ...p, projectId: 'fixture', version: 1, archivedAt: null })) as PageDto[];
function App() {
  const [pages, setPages] = useState(initial);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [enabled, setEnabled] = useState(true);
  const [opened, setOpened] = useState('');
  const [moves, setMoves] = useState(0);
  const expand = useCallback((id: string) => setCollapsed(s => s.has(id) ? new Set([...s].filter(x => x !== id)) : s), []);
  const kids = (parent: string | null) => pages.filter(p => p.parentId === parent).sort((a, b) => a.position < b.position ? -1 : a.position > b.position ? 1 : 0);
  const row = (p: PageDto, depth: number): React.ReactNode => <li key={p.id}><PageDragRow page={p} depth={depth} className="flex min-h-11 items-center rounded-lg hover:bg-zinc-100">{handle => <>
    <button className="size-11 shrink-0" aria-label={`Aufklappen ${p.id}`} onClick={() => setCollapsed(s => s.has(p.id) ? new Set([...s].filter(x => x !== p.id)) : new Set([...s, p.id]))}>›</button>
    <a {...handle} draggable={false} data-page-drag={p.id} href={`#${p.id}`} onClick={e => { e.preventDefault(); setOpened(p.id); }} className="min-w-0 flex-1 py-3">{p.title}</a>
  </>}</PageDragRow>{!collapsed.has(p.id) && <ul>{kids(p.id).map(p => row(p, depth + 1))}</ul>}</li>;
  return <main className="p-5"><h1 className="mb-4 text-xl font-semibold">Notizen</h1><div className="max-w-80"><PageTreeDrag pages={pages} enabled={enabled} onExpand={expand} onMove={(p, move) => {
    const siblings = kids(move.parentId).filter(x => x.id !== p.id); const i = siblings.findIndex(x => x.id === move.beforeId);
    const position = i >= 0 ? keyBetween(siblings[i - 1]?.position ?? null, siblings[i]!.position) : keyBetween(siblings.at(-1)?.position ?? null, null);
    setPages(s => s.map(x => x.id === p.id ? { ...x, parentId: move.parentId, position } : x)); setMoves(n => n + 1);
  }}><ul>{kids(null).map(p => row(p, 0))}</ul></PageTreeDrag></div>
    <button className="mt-5 min-h-11" onClick={() => setEnabled(!enabled)}>Ziehen umschalten</button>
    <output data-state className="hidden">{JSON.stringify({ pages, opened, moves, enabled })}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
