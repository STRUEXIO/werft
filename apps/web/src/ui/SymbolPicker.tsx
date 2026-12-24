import '../i18n/deLazy.js';
import { useMemo, useRef, useState } from 'react';
import type { SymbolId } from '@werft/domain';
import { t } from '../i18n/index.js';
import { SymbolIcon } from './SymbolIcon.js';
import { canonicalSymbol, findSymbols, symbolLabel } from './symbolSearch.js';
import { SYMBOL_COUNT } from './symbolData.js';

const PAGE_SIZE = 96;
const buttonClass = 'grid size-11 place-items-center rounded-lg border border-zinc-200 hover:bg-zinc-100 aria-pressed:bg-zinc-200 dark:border-zinc-700 dark:hover:bg-zinc-800 dark:aria-pressed:bg-zinc-700';
export function SymbolPicker({value,onChange}: {value?: SymbolId | null; onChange: (value: SymbolId | null) => void}) {
  const [search,setSearch] = useState('');
  const [page,setPage] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const matches = useMemo(()=>findSymbols(search),[search]);
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const selected = value ? canonicalSymbol(value) : null;
  const changePage = (next: number) => { setPage(next); grid.current?.scrollTo({top:0}); };
  return <fieldset className="space-y-2" data-symbol-picker="">
    <legend className="text-sm font-medium">{t('symbol.choose')}</legend>
    <p className="text-xs text-zinc-500">{t('symbol.catalogHint',{count:SYMBOL_COUNT})}</p>
    <input aria-label={t('symbol.search')} placeholder={t('symbol.search')} value={search} onChange={e=>{setSearch(e.target.value);changePage(0);}} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-transparent px-3 dark:border-zinc-600" />
    {value && <p className="flex items-center gap-2 text-sm"><SymbolIcon name={value}/>{t('symbol.selected',{name:symbolLabel(value)})}</p>}
    <p className="text-xs text-zinc-500" role="status">{t('symbol.results',{count:matches.length})}</p>
    <div ref={grid} className="flex max-h-60 flex-wrap gap-1 overflow-y-auto" data-symbol-grid="">
      <button type="button" title={t('symbol.none')} aria-label={t('symbol.none')} aria-pressed={!value} onClick={()=>onChange(null)} className={buttonClass}>∅</button>
      {matches.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(id=><button type="button" key={id} data-symbol={id} title={`${symbolLabel(id)} · ${id}`} aria-label={symbolLabel(id)} aria-pressed={selected===id} onClick={()=>onChange(id)} className={buttonClass}><SymbolIcon name={id}/></button>)}
    </div>
    {!matches.length && <p className="text-sm text-zinc-500">{t('symbol.empty')}</p>}
    {pages>1 && <div className="flex items-center justify-between gap-2 text-sm">
      <button type="button" className="min-h-11 rounded-lg px-2 disabled:opacity-40" disabled={page===0} onClick={()=>changePage(page-1)}>{t('symbol.previous')}</button>
      <span>{t('symbol.page',{page:page+1,pages})}</span>
      <button type="button" className="min-h-11 rounded-lg px-2 disabled:opacity-40" onClick={()=>changePage(page+1)} disabled={page+1>=pages}>{t('symbol.next')}</button>
    </div>}
  </fieldset>;
}
