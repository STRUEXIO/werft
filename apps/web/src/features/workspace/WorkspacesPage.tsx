import { WorkspaceMark } from './WorkspaceMark.js';
import { WorkspaceSymbol } from '../../ui/WorkspaceSymbol.js';
import '../../i18n/deLazy.js';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useMe } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { Button, Card } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { CreateWorkspaceForm } from './CreateWorkspaceForm.js';
export function WorkspacesPage() {
  const me = useMe();
  const [creating, setCreating] = useState(false);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-2xl font-semibold"><WorkspaceSymbol className="size-6" />{t('shell.workspaces')}</h1>
        {me.data?.user.isInstanceAdmin && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden />{t('admin.newWorkspace')}
          </Button>
        )}
      </div>
      <p className="text-sm text-zinc-500">{t('admin.workspacesHint')}</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {me.data?.workspaces
          .filter((w) => w.role !== 'guest')
          .map((w) => (
            <Card key={w.id}>
              <h2 className="flex min-w-0 items-center gap-3 font-semibold"><WorkspaceMark workspaceId={w.id} /><span className="min-w-0 break-words">{w.name}</span></h2>
              <Link className="mt-3 inline-flex min-h-11 items-center text-sm underline" to="/w/$workspaceId/einstellungen" params={{ workspaceId: w.id }}>
                {t('ws.settings')}
              </Link>
            </Card>
          ))}
      </div>
      {creating && me.data?.user.isInstanceAdmin && (
        <Sheet open onClose={() => setCreating(false)} title={t('admin.newWorkspace')}>
          <CreateWorkspaceForm onCreated={() => setCreating(false)} />
        </Sheet>
      )}
    </div>
  );
}
