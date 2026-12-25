import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import type { AttachmentDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';

const AttachmentPreview = lazy(() => import('./AttachmentPreview.js').then(m => ({ default: m.AttachmentPreview })));

export function AttachmentActions({ attachment, projectId, children }: {
  attachment: Pick<AttachmentDto, 'id' | 'name' | 'size' | 'mime'>;
  projectId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { id, name } = attachment;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <button type="button" aria-label={t('attach.preview', { name })} onClick={() => setOpen(true)}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
        {children}
      </button>
      <a href={`/api/attachments/${id}`} download={name} aria-label={t('attach.download', { name })}
        className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
        <Download className="size-4" aria-hidden />
      </a>
      {open && <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
        <AttachmentPreview attachment={{ ...attachment, projectId }} onClose={() => setOpen(false)} />
      </Suspense>}
    </div>
  );
}
