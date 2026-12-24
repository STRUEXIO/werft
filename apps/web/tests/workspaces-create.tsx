/** Echte Arbeitsgruppen-Übersicht; API und Rollen werden vom Browsertest bereitgestellt. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRouter, RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { queryClient } from '../src/platform/queries.js';
import { WorkspacesPage } from '../src/features/workspace/WorkspacesPage.js';
import '../src/index.css';
import { initLanguage } from '../src/i18n/index.js';

const root = createRootRoute({ component: () => <main className="mx-auto max-w-6xl p-4"><WorkspacesPage /></main> });
const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
await initLanguage();
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
