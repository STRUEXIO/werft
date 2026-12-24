import { ArrowDown, ArrowDownAZ, ArrowUp, CalendarDays, Check, Circle, GripVertical } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { MenuItem, MenuLabel, MenuSeparator } from '../../ui/Menu.js';
import { LIST_SORTS, type ListOrder, type ListSort } from './listSort.js';

const label = (sort: ListSort) => t(`listSort.${sort}`);
const icons = { position: GripVertical, title: ArrowDownAZ, due: CalendarDays, status: Circle };
export default function ListSortItems({ value, onChange }: { value: ListOrder; onChange: (value: ListOrder) => void }) {
  return <>
    <MenuLabel>{t('listSort.label')}</MenuLabel>
    {LIST_SORTS.map(sort => { const Icon = icons[sort]; return <MenuItem key={sort} onSelect={() => onChange({ sort, dir: 'asc' })}><Icon className="size-4" aria-hidden /><span className="flex-1">{label(sort)}</span>{value.sort === sort && <Check className="size-4" aria-hidden />}</MenuItem>; })}
    {value.sort !== 'position' && <><MenuSeparator />{(['asc', 'desc'] as const).map(dir => <MenuItem key={dir} onSelect={() => onChange({ ...value, dir })}>{dir === 'asc' ? <ArrowUp className="size-4" aria-hidden /> : <ArrowDown className="size-4" aria-hidden />}<span className="flex-1">{t(`listSort.${dir}`)}</span>{value.dir === dir && <Check className="size-4" aria-hidden />}</MenuItem>)}</>}
  </>;
}
