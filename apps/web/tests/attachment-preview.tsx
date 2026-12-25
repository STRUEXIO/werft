import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/platform/queries.js';
import { RightsProvider } from '../src/platform/rights.js';
import { Attachments } from '../src/features/project/Collab.js';
import { Sheet } from '../src/ui/Sheet.js';
import '../src/index.css';
import { AttachmentList } from '../src/features/files/FilesView.js';
import MetaPopover from '../src/features/project/MetaPopovers.js';
import type { TaskDto } from '@werft/contracts';

import { UsabilityFixture } from './task-usability.js';

function Fixture() {
  if (new URLSearchParams(location.search).has('usability')) return <UsabilityFixture />;
  return <AttachmentFixture />;
}

function AttachmentFixture() {
  const [open, setOpen] = useState(true);
  const surface = new URLSearchParams(location.search).get('surface');
  if (surface) return <QueryClientProvider client={queryClient}>
    {surface === 'files' ? <AttachmentList projectId="project" onOpenTask={() => setOpen(false)} /> :
      <MetaPopover task={{ id: 'task', projectId: 'project', title: 'Review documents' } as TaskDto}
        kind="attachments" onOpen={() => setOpen(false)} onClose={() => {}} />}
    {!open && <span>Task opened</span>}
  </QueryClientProvider>;
  return <QueryClientProvider client={queryClient}><RightsProvider project={{ role: 'lead', archived: false }}>
    <button onClick={() => setOpen(true)}>Aufgabe öffnen</button>
    <Sheet open={open} title="Unterlagen prüfen" onClose={() => setOpen(false)}>
      <h2 className="mb-4 text-xl font-semibold">Material und Zusammenhänge</h2>
      <Attachments projectId="project" taskId="task" members={[]} isLead />
    </Sheet>
  </RightsProvider></QueryClientProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
