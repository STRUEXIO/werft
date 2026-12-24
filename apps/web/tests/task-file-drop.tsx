import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TaskListDto, SectionDto, ProjectMemberDto, TaskStatusDto } from '@werft/contracts';
import { TaskFileDrop } from '../src/features/project/TaskFileDrop.js';
import { RightsProvider } from '../src/platform/rights.js';
import { outbox } from '../src/platform/sync.js';
import { Sheet } from '../src/ui/Sheet.js';
import '../src/index.css';

const lists = [{ id: 'list-a', name: 'Vorbereitung' }, { id: 'list-b', name: 'Durchführung' }] as TaskListDto[];
const sections = [{ id: 'section-a', listId: 'list-b', name: 'Unterlagen' }] as SectionDto[];
const members = [{ userId: 'mara', name: 'Mara Becker', role: 'lead' }] as ProjectMemberDto[];
const statuses = [{ id: 'open', name: 'Offen', category: 'open' }, { id: 'active', name: 'In Arbeit', category: 'active' }, { id: 'done', name: 'Erledigt', category: 'done' }] as TaskStatusDto[];
const board = new URLSearchParams(location.search).has('board');
outbox.setUser('mara');
function Fixture() {
  const [opened, setOpened] = useState('');
  const [readonly, setReadonly] = useState(false);
  const [portal, setPortal] = useState(false);
  return <RightsProvider project={{ role: 'lead', archived: readonly }}><main className="mx-auto max-w-5xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Messeauftritt · Aufgaben</h1>
    <button onClick={() => setReadonly(v => !v)}>Leserechte umschalten</button>
    <TaskFileDrop projectId="project" lists={lists} sections={sections} statuses={board ? statuses : undefined} members={members} onOpen={setOpened}>
      {board ? <div className="flex gap-4">{statuses.map(s => <section key={s.id} data-status-id={s.id} className="min-h-64 flex-1 rounded-xl border p-4"><h2>{s.name}</h2></section>)}</div> : <>
      <section data-file-task-list="list-a" className="mb-6 rounded-xl border p-4"><h2>Vorbereitung</h2><p className="py-4">Standkonzept abstimmen</p><button onClick={() => setPortal(true)}>Bestehende Aufgabe öffnen</button></section>
      <section data-file-task-list="list-b" className="rounded-xl border p-4"><h2>Durchführung</h2><div data-file-task-section="section-a" className="mt-4 min-h-32 rounded-lg bg-zinc-50 p-4"><h3>Unterlagen</h3><p className="py-4">Briefing versenden</p></div></section>
      </>}
      {portal && <Sheet open title="Bestehende Aufgabe" onClose={() => setPortal(false)}><p data-existing-target="">Dateien gehören hier zur bestehenden Aufgabe.</p></Sheet>}
    </TaskFileDrop>
    <output data-opened="">{opened}</output>
  </main></RightsProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
