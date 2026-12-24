import { initLanguage } from '../src/i18n/index.js';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FileDto } from '@werft/contracts';
import { FileGrid } from '../src/features/files/FileGrid.js';
import { initPreview } from '../src/platform/preview.js';
import '../src/index.css';

initPreview();
const file = (id: string, name: string, mime: string, size = 1000): FileDto => ({ id, projectId: 'project', name, mime, size, version: 1, versionNumber: 1, versionCount: 1, folderId: null, uploaderId: null, updatedAt: '', createdAt: '', deletedAt: null, taskIds: [], openComments: 0, approval: null, unread: false });
const initial = [file('pdf', 'Anmeldeformular.pdf', 'application/pdf'), file('office', 'Besprechung.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), file('image', 'Standfoto.png', 'image/png'), file('text', 'Checkliste.txt', 'text/plain'), file('video', 'Rundgang.webm', 'video/webm'), file('audio', 'Mitschnitt.mp3', 'audio/mpeg'), file('zip', 'Archiv.zip', 'application/zip'), file('broken', 'Beschädigt.pdf', 'application/pdf'), file('large', 'Groß.pdf', 'application/pdf', 30_000_000), file('denied', 'Entzogen.pdf', 'application/pdf')];
function Fixture() {
  const [files, setFiles] = useState(initial);
  const [open, setOpen] = useState('');
  const [shown, setShown] = useState(true);
  return <main className="p-5">
    <h1 className="mb-4 text-2xl">Dateien</h1>
    <div className="mb-4 flex gap-6"><button onClick={() => setFiles(files.map(f => ({ ...f, version: f.version + 1, versionNumber: f.versionNumber + 1 })))}>Neue Fassung</button><button onClick={() => setShown(!shown)}>Raster wechseln</button><button onClick={() => { document.documentElement.dataset.theme = 'dark'; }}>Dunkel</button></div>
    <output>{open}</output>
    {shown && <FileGrid folders={[]} files={files} tags={[]} onOpenFolder={() => {}} onOpenFile={f => setOpen(f.name)} />}
    <div style={{ height: 2200 }} />
    <FileGrid folders={[]} files={[file('below', 'Später.pdf', 'application/pdf')]} tags={[]} onOpenFolder={() => {}} onOpenFile={f => setOpen(f.name)} />
  </main>;
}
await initLanguage();
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><Fixture /></QueryClientProvider>);
