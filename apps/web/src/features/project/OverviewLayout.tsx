import { Children, Fragment, isValidElement, lazy, Suspense, useState, type ReactNode } from 'react';
import { ArrowUp, ArrowDown, SlidersHorizontal } from 'lucide-react';
import type { ProjectDto } from '@werft/contracts';
import { Button } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { updateProject } from './projectActions.js';
export const OVERVIEW_BLOCKS = ['steps','pinned','state','signals','statistics','journal','upcoming','activity'] as const;
const label = (key: string) => t(`overview.block.${key}` as MessageKey);
/** ADR 0334: „Übersicht anpassen“ öffnet den Widget-Editor (die Leitung ordnet für alle) */
const OverviewWidgetEditor = lazy(() => import('./OverviewWidgetEditor.js').then((m) => ({ default: m.OverviewWidgetEditor })));
export function OverviewCustomize({ project }: { project: ProjectDto }) {
  const [open, setOpen] = useState(false);
  if (project.role !== 'lead' || project.archived || project.preview) return null;
  return <><Button variant="ghost" onClick={() => setOpen(true)} data-ow-open=""><SlidersHorizontal className="size-4" />{t('overview.configure')}</Button>{open && <Suspense fallback={null}><OverviewWidgetEditor project={project} onClose={() => setOpen(false)} /></Suspense>}</>;
}
/** Bisheriger Auswahldialog (Reihenfolge der Bereiche) – bleibt für Bestandsdaten erhalten, nicht mehr verlinkt */
export function OverviewBlocksCustomize({ project }: { project: ProjectDto }) {
  const [open, setOpen] = useState(false);
  const [blocks, setBlocks] = useState<string[]>([]);
  if (project.role !== 'lead' || project.archived || project.preview) return null;
  const move = (i: number, delta: number) => setBlocks(old => { const next = [...old]; [next[i], next[i + delta]] = [next[i + delta]!, next[i]!]; return next; });
  return <><Button variant="ghost" onClick={() => { setBlocks(project.overviewBlocks ?? [...OVERVIEW_BLOCKS]); setOpen(true); }}><SlidersHorizontal className="size-4" />{t('overview.configure')}</Button>{open && <Sheet open onClose={() => setOpen(false)} title={t('overview.configure')}><p className="mb-4 text-sm text-zinc-500">{t('overview.configureHint')}</p><div className="space-y-2">{[...blocks, ...OVERVIEW_BLOCKS.filter(k => !blocks.includes(k))].map((key, i) => <div key={key} className="flex items-center gap-2 rounded-xl border border-zinc-200 p-2 dark:border-zinc-700"><label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-sm"><input type="checkbox" checked={blocks.includes(key)} onChange={e => setBlocks(old => e.target.checked ? [...old, key] : old.filter(k => k !== key))} />{label(key)}</label>{blocks.includes(key) && <><Button variant="ghost" disabled={i === 0} aria-label={t('overview.moveUp', { name: label(key) })} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button><Button variant="ghost" disabled={i === blocks.length - 1} aria-label={t('overview.moveDown', { name: label(key) })} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button></>}</div>)}</div><div className="mt-4 flex flex-wrap gap-2"><Button variant="primary" onClick={() => { updateProject(project, { overviewBlocks: blocks }, { overviewBlocks: blocks }); setOpen(false); }}>{t('common.save')}</Button><Button variant="ghost" onClick={() => setBlocks([...OVERVIEW_BLOCKS])}>{t('overview.reset')}</Button></div></Sheet>}</>;
}
/** DOM-Reihenfolge folgt der Einstellung, einschließlich Tastatur und Screenreader. */
export function OverviewLayout({ project, children }: { project: ProjectDto; children: ReactNode }) {
  const flatten = (nodes: ReactNode): ReactNode[] => Children.toArray(nodes).flatMap(node => isValidElement<{ children?: ReactNode }>(node) && node.type === Fragment ? flatten(node.props.children) : [node]);
  const all = flatten(children), order = project.overviewBlocks ?? OVERVIEW_BLOCKS;
  const block = (node: ReactNode) => isValidElement<{ 'data-overview-block'?: string }>(node) ? node.props['data-overview-block'] : undefined;
  return <div className="space-y-4">{all.filter(n => !block(n))}{order.map(key => all.find(n => block(n) === key))}</div>;
}
