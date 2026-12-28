import { lazy, memo, Suspense } from 'react';
import type { ProjectMemberDto } from '@werft/contracts';
import { Users } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Menu } from '../../ui/Menu.js';
import { ListSortButton } from './ListSortButton.js';
import type { ListOrder } from './listSort.js';
const Items = lazy(() => import('./TaskPersonItems.js'));
function TaskFilters({ person, onPerson, includeSubtasks, onSubtasks, members, order, onOrder, canSort }: { person: string; onPerson: (v: string) => void; includeSubtasks: boolean; onSubtasks: (value: boolean) => void; members: ProjectMemberDto[]; order: ListOrder; onOrder: (order: ListOrder) => void; canSort: boolean }) {
  const name = person === 'me' ? t('taskPerson.me') : person === 'none' ? t('taskPerson.none') : members.find(m => m.userId === person)?.name ?? t('taskPerson.label');
  return <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2" data-task-person-filter=""><Menu text compactMobile label={t('taskPerson.label')} trigger={<><Users className={person ? "size-4 sm:mr-2" : "size-5"} aria-hidden />{person && <span className="hidden max-w-36 truncate sm:inline">{name}</span>}{person && <span className="ml-1 size-2 rounded-full bg-[var(--color-accent)]" aria-hidden />}</>}>{() => <Suspense fallback={<span>{t('common.loading')}</span>}><Items includeSubtasks={includeSubtasks} onSubtasks={onSubtasks} person={person} onPerson={onPerson} members={members} /></Suspense>}</Menu>{canSort && <ListSortButton value={order} onChange={onOrder} />}</div>;
}

export default memo(TaskFilters);
