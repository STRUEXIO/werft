import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/platform/queries.js';
import { RightsProvider } from '../src/platform/rights.js';
import { Attachments } from '../src/features/project/Collab.js';
import { Sheet } from '../src/ui/Sheet.js';
import '../src/index.css';
function Fixture() {
  const [open, setOpen] = useState(true);
  return <QueryClientProvider client={queryClient}><RightsProvider project={{ role: 'lead', archived: false }}>
    <button onClick={() => setOpen(true)}>Aufgabe öffnen</button>
    <Sheet open={open} title="Unterlagen prüfen" onClose={() => setOpen(false)}>
      <h2 className="mb-4 text-xl font-semibold">Material und Zusammenhänge</h2>
      <Attachments projectId="project" taskId="task" members={[]} isLead />
    </Sheet>
  </RightsProvider></QueryClientProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
