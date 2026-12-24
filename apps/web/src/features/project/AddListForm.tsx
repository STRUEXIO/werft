import { t } from '../../i18n/index.js';
import type { TaskListDto } from '@werft/contracts';
import { InlineName } from './TaskList.js';
import { createList } from './structureActions.js';
export default function AddListForm({ projectId, lists, areaId, onGuide, setAdding }: { projectId: string; lists: TaskListDto[]; areaId: string | null; onGuide?: () => void; setAdding: (v: boolean) => void }) {

  return (
    <div className="space-y-1">
      <div className="flex">
        <InlineName
          value=""
          label={t('list.namePlaceholder')}
          onDone={(name) => {
            setAdding(false);
            if (name) void createList(projectId, name, lists, areaId);
          }}
        />
      </div>
      {/* Audit 0.36 F03: beim Ausbauen kurz erklären, wann eine Liste hilft – und was es sonst gibt */}
      {onGuide && (
        <p className="flex flex-wrap items-center gap-x-1 px-1 text-xs text-zinc-500">
          {t('structure.listTip')}
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => (setAdding(false), onGuide())} className="min-h-9 rounded px-1 font-medium text-[var(--color-accent-text)] underline-offset-2 hover:underline">
            {t('structure.which')}
          </button>
        </p>
      )}
    </div>
  );
}
