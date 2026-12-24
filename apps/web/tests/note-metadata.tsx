import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { PageDto } from '@werft/contracts';
import { NoteMetadata, NoteTemplateSheet, noteTags } from '../src/features/docs/NoteMetadata.js';
import { NoteFilterControls } from '../src/features/docs/NoteFilterControls.js';
import { emptyNoteFilters, filterNotes } from '../src/features/docs/noteFilters.js';
import { outbox } from '../src/platform/sync.js';
import { keys, queryClient } from '../src/platform/queries.js';
import '../src/index.css';

const page = { id: 'note', projectId: 'fixture', title: 'Wöchentliche Besprechung', areaId: null, noteDate: null, tags: [], version: 1, position: 'a', updatedAt: '2026-11-05T12:00:00Z', archivedAt: null } as unknown as PageDto;
queryClient.setQueryData(keys.pages('fixture'), { items: [page] });
outbox.setUser('fixture');
(window as unknown as { updateNote: (p: PageDto) => void }).updateNote = p => queryClient.setQueryData(keys.pages('fixture'), { items: [p] });
function App() {
  const [template, setTemplate] = useState(false);
  const [created, setCreated] = useState<unknown>(null);
  const [filters, setFilters] = useState({ ...emptyNoteFilters });
  const { data } = useQuery({ queryKey: keys.pages('fixture'), queryFn: () => ({ items: [page] }), staleTime: Infinity });
  const pages = data!.items;
  return <main className="mx-auto max-w-4xl p-5"><h1 className="text-2xl font-semibold">{page.title}</h1>
    <NoteMetadata page={pages[0]!} pages={pages} editable={!location.search.includes('readonly')} />
    <div className="mt-8 max-w-72"><NoteFilterControls filters={filters} tags={noteTags(pages)} onChange={setFilters} />
      <output data-results>{filterNotes(pages, filters, () => true).map(p => p.title).join(', ')}</output></div>
    <button className="mt-8 min-h-11" onClick={() => setTemplate(true)}>Aus Vorlage</button>
    {template && <NoteTemplateSheet onClose={() => setTemplate(false)} onCreate={(title, template, noteDate) => { setCreated({ title, template, noteDate }); setTemplate(false); }} />}
    <output data-created>{JSON.stringify(created)}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><App /></QueryClientProvider>);
