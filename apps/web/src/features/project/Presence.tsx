import { Eye } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useOthersInProject, useViewers } from '../../platform/presence.js';
import { Avatar } from './Pickers.js';
import { useProjectSnapshot } from '../../platform/queries.js';

/**
 * Presence (package P9, concept “who is there”): Avatars in the project header and an indication of who has the
 * same task open.
 */
export function PresenceAvatars({ projectId }: { projectId: string }) {
  const others = useOthersInProject(projectId);
  const snapshot = useProjectSnapshot(projectId, others.length > 0);
  if (!others.length) return null;
  const names = others.map((p) => p.name).join(', ');
  return (
    <span className="flex items-center -space-x-2 px-1" role="group" aria-label={t('presence.here', { names })} title={t('presence.here', { names })}>
      {others.slice(0, 3).map((p) => (
        <Avatar key={p.userId} name={p.name} image={snapshot.data?.members.find(m => m.userId === p.userId)?.image} />
      ))}
      {others.length > 3 && <span className="pl-2 text-xs text-zinc-500">+{others.length - 3}</span>}
    </span>
  );
}

/** Small eye on line/card: someone else has this task open right now */
export function ViewersMark({ projectId, taskId }: { projectId: string; taskId: string }) {
  const names = useViewers(projectId, taskId);
  if (!names) return null;
  const label = t('presence.viewing', { names: names.split('\n').join(', ') });
  return (
    <span aria-label={label} title={label} className="flex items-center px-1 text-[var(--color-accent-text)]">
      <Eye className="size-3.5" aria-hidden />
    </span>
  );
}

/** In the details: “Mia has this task also open” */
export function ViewersNotice({ projectId, taskId }: { projectId: string; taskId: string }) {
  const names = useViewers(projectId, taskId);
  if (!names) return null;
  return (
    <p role="status" className="flex items-center gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-800">
      <Eye className="size-4 text-[var(--color-accent-text)]" aria-hidden />
      {t('presence.alsoOpen', { names: names.split('\n').join(', ') })}
    </p>
  );
}
