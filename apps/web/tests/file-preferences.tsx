import React from 'react';
import { createRoot } from 'react-dom/client';
import { createRootRoute, createRoute, createRouter, RouterProvider, Outlet, Link, useNavigate } from '@tanstack/react-router';
import { useFileFilters } from '../src/features/files/useFileFilters.js';
import { useFileSort } from '../src/features/files/FileOrder.js';
import { LayoutSwitch } from '../src/features/files/FileViews.js';
import '../src/index.css';

const root = createRootRoute({ component: () => <main className="p-5"><nav className="mb-5 flex gap-4"><Link to="/">Übersicht</Link><Link to="/p/$projectId/dateien" params={{ projectId: 'one' }}>Dateien eins</Link><Link to="/p/$projectId/dateien" params={{ projectId: 'two' }}>Dateien zwei</Link></nav><Outlet /></main> });
const home = createRoute({ getParentRoute: () => root, path: '/', component: () => <h1>Übersicht</h1> });
const files = createRoute({ getParentRoute: () => root, path: '/p/$projectId/dateien', validateSearch: (s: Record<string, unknown>) => s, component: () => {
  const { projectId } = files.useParams(); return <Files key={projectId} projectId={projectId} />;
} });
function Files({ projectId }: { projectId: string }) {
  const raw = files.useSearch();
  const f = useFileFilters(projectId, 'user', String(raw.ablage || 'ablage'));
  const [sort, setSort] = useFileSort(projectId, 'user');
  const navigate = useNavigate();
  const set = (search: Record<string, unknown>) => void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search });
  return <><h1>Dateien {projectId}</h1><output data-filters>{JSON.stringify(f)}</output><output data-sort>{JSON.stringify(sort)}</output>
    <LayoutSwitch layout={f.layout === 'raster' ? 'raster' : 'liste'} onChange={layout => set({ ...f, layout: layout === 'raster' ? layout : undefined })} />
    <div className="flex gap-4"><button onClick={() => set({ ...f, typ: 'pdf', suche: 'Formular', umfang: 'projekt' })}>PDF filtern</button><button onClick={() => set({ layout: f.layout })}>Zurücksetzen</button><button onClick={() => setSort({ key: 'size', dir: 'desc' })}>Größe absteigend</button><button onClick={() => set({})}>Gespeicherte leere Ansicht</button></div>
  </>;
}
const router = createRouter({ routeTree: root.addChildren([home, files]) });
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
