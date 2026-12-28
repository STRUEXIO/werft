import type { ProjectMemberDto } from '@werft/contracts';
import { CheckboxItem } from '@radix-ui/react-dropdown-menu';
import { Check, Square, SquareCheck } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { MenuItem, MenuSeparator } from '../../ui/Menu.js';
export default function TaskPersonItems({ person, onPerson, includeSubtasks, onSubtasks, members }: { person: string; onPerson: (v: string) => void; includeSubtasks: boolean; onSubtasks: (value: boolean) => void; members: ProjectMemberDto[] }) {
  const options = [{ id: '', name: t('taskPerson.all') }, { id: 'me', name: t('taskPerson.me') }, { id: 'none', name: t('taskPerson.none') }, ...members.map(m => ({ id: m.userId, name: m.name }))];
  const Box = includeSubtasks ? SquareCheck : Square;
  return <>
    {options.map(o => <MenuItem key={o.id} onSelect={() => onPerson(o.id)} data-task-person={o.id || 'all'}><span className="flex-1">{o.name}</span>{person === o.id && <Check className="size-4" aria-hidden />}</MenuItem>)}
    <MenuSeparator />
    <CheckboxItem
      checked={includeSubtasks}
      onCheckedChange={onSubtasks}
      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 outline-none data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800"
    >
      <Box className="size-4 shrink-0" aria-hidden />
      {t('taskPerson.subtasks')}
    </CheckboxItem>
  </>;
}
