import type { ProjectMemberDto } from '@werft/contracts';
import { Check } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { MenuItem } from '../../ui/Menu.js';
export default function TaskPersonItems({ person, onPerson, members }: { person: string; onPerson: (v: string) => void; members: ProjectMemberDto[] }) {
  const options = [{ id: '', name: t('taskPerson.all') }, { id: 'me', name: t('taskPerson.me') }, { id: 'none', name: t('taskPerson.none') }, ...members.map(m => ({ id: m.userId, name: m.name }))];
  return options.map(o => <MenuItem key={o.id} onSelect={() => onPerson(o.id)} data-task-person={o.id || 'all'}><span className="flex-1">{o.name}</span>{person === o.id && <Check className="size-4" aria-hidden />}</MenuItem>);
}
