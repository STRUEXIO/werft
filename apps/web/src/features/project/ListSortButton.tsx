import { lazy, Suspense } from 'react';
import { ArrowDownAZ } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Menu } from '../../ui/Menu.js';
import type { ListOrder } from './listSort.js';
const Items=lazy(()=>import('./ListSortItems.js'));
export function ListSortButton({value,onChange}:{value:ListOrder;onChange:(value:ListOrder)=>void}) { return <Menu text compactMobile label={t('listSort.label')} trigger={<><ArrowDownAZ className="size-4 sm:mr-2" aria-hidden /><span className="hidden sm:inline">{value.sort==='position'?t('listSort.label'):t(`listSort.${value.sort}`)}</span></>}>{()=> <Suspense fallback={<span>{t('common.loading')}</span>}><Items value={value} onChange={onChange}/></Suspense>}</Menu>; }
