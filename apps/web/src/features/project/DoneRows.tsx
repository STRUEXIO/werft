import { useMemo, useRef } from 'react';
import type { TaskDto, ProjectMemberDto, LabelDto, TaskListDto } from '@werft/contracts';
import { TaskRow, type RowActions } from './TaskList.js';
const NO_LISTS: TaskListDto[] = [];
const NO_SECTIONS: never[] = [];
export default function DoneRows({ tasks, members, labels, list, onOpen }: { tasks: TaskDto[]; members: ProjectMemberDto[]; labels: LabelDto[]; list: TaskListDto; onOpen: (id: string) => void }) {
  const open = useRef(onOpen);
  open.current = onOpen;
  const actions = useMemo<RowActions>(
    () => ({
      edit: (id) => open.current(id),
      editDone: () => { },
      focus: () => { },
      keyDown: (e, task) => {
        if (e.target === e.currentTarget && e.key === 'Enter') open.current(task.id);
      },
      open: (id) => open.current(id),
      move: () => { },
      moveToList: () => { },
      picker: () => { },
      position: () => ({ index: 0, count: 0 }),
      sections: () => NO_SECTIONS,
      moveToSection: () => { },
    }),
    [],
  );
  return (
    <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
      {tasks.map((task, index) => (
        <TaskRow key={task.id} task={task} members={members} labels={labels} lists={NO_LISTS} currentList={list} tabbable={index === 0} editing={false} picker={null} actions={actions} fixedOrder />
      ))}
    </ul>
  );
}
