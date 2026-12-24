import '../../i18n/deLazy.js';
// Distinct basename prevents the panel from colliding with noteSide.ts on Windows.
import { lazy, Suspense } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Paperclip } from 'lucide-react';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { usePublishedMaterial } from './NoteMaterial.js';
import { useNoteSide } from './noteSide.js';
import type { AreaDto, ProjectSnapshotDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useFile } from '../../platform/queries.js';
import { Sheet } from '../../ui/Sheet.js';
import { Notice } from '../../ui/ui.js';

const FilePreview = lazy(() => import('../files/FilePreview.js').then((m) => ({ default: m.FilePreview })));
const EventSheet = lazy(() => import('../schedule/EventsView.js').then((m) => ({ default: m.EventSheet })));

const linkClass = 'inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';

/**
 * ADR 0226: Datei bzw. Termin angedockt neben der Notiz. Dieselben Arbeitsplätze wie in Ablage und Terminen
 * (`FilePreview`, `EventSheet`) – ob ausgewichen oder überlagert wird, entscheidet wie überall `syncDock` (ADR 0223).
 * „In Ablage öffnen“ bzw. „In Terminen öffnen“ ist der Weg ins Werkzeug mit allem Drumherum.
 */
export function NoteSide({
  snapshot,
  areas,
  fileId,
  eventId,
  onClose,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  areas: AreaDto[];
  fileId?: string;
  eventId?: string;
  onClose: () => void;
  onOpenTask: (id: string) => void;
}) {
  const projectId = snapshot.project.id;
  return (
    <Suspense fallback={null}>
      {fileId ? (
        <SideFile snapshot={snapshot} fileId={fileId} onClose={onClose} onOpenTask={onOpenTask} />
      ) : eventId && snapshot.project.tools.includes('events') ? (
        <EventSheet
          snapshot={snapshot}
          areas={areas}
          eventId={eventId}
          onClose={onClose}
          onOpenTask={onOpenTask}
          actions={
            <>
              <MaterialMenu current={eventId} />
              <Link to="/p/$projectId/termine" params={{ projectId }} search={{ termin: eventId }} className={linkClass} data-side-in-tool="event">
                {t('noteSide.inEvents')}
              </Link>
            </>
          }
        />
      ) : null}
    </Suspense>
  );
}

function SideFile({ snapshot, fileId, onClose, onOpenTask }: { snapshot: ProjectSnapshotDto; fileId: string; onClose: () => void; onOpenTask: (id: string) => void }) {
  const projectId = snapshot.project.id;
  const q = useFile(projectId, fileId, true);
  if (q.isError)
    return (
      <Sheet open dock onClose={onClose} title={t('tools.files')}>
        <Notice kind="info">{t('noteSide.fileGone')}</Notice>
      </Sheet>
    );
  const file = q.data ?? null;
  return (
    <FilePreview
      file={file}
      members={snapshot.members}
      float
      onClose={onClose}
      onOpenTask={onOpenTask}
      actions={
        file ? (
          <>
            <MaterialMenu current={file.id} />
            {snapshot.project.tools.includes('files') && (
              <Link to="/p/$projectId/dateien" params={{ projectId }} search={{ ...(file.folderId ? { ordner: file.folderId } : {}), datei: file.id }} className={linkClass} data-side-in-tool="file">
                {t('noteSide.inFiles')}
              </Link>
            )}
          </>
        ) : undefined
      }
    />
  );
}

/** Material der Notiz direkt in der Leiste – die Leiste liegt über dem Kopf der Notiz, ein Wechsel bleibt ein Klick */
function MaterialMenu({ current }: { current: string }) {
  const { rows } = usePublishedMaterial();
  const side = useNoteSide();
  const navigate = useNavigate();
  const others = rows.filter((r) => r.id !== current);
  if (!others.length || !side.projectId) return null;
  return (
    <Menu label={t('noteSide.material')} trigger={<span className="inline-flex items-center gap-1" data-side-material=""><Paperclip className="size-4" aria-hidden /><span className="text-xs">{others.length}</span></span>}>
      {others.map((r) => (
        <MenuItem
          key={`${r.kind}:${r.id}`}
          data-side-material-item={r.id}
          hint={r.heading ?? undefined}
          onSelect={() =>
            r.kind === 'page'
              ? void navigate({ to: '/p/$projectId/notizen', params: { projectId: side.projectId! }, search: { seite: r.id } })
              : setTimeout(() => side.open({ kind: r.kind as 'file' | 'event' | 'task', id: r.id }), 0)
          }
        >
          {r.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
