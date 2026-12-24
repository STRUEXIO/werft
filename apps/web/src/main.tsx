import './platform/zodConfig.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { router } from './app/router.js';
import { queryClient } from './platform/queries.js';
import { restorePersisted } from './platform/persist.js';
import { initPreview, preview } from './platform/preview.js';
import { registerServiceWorker } from './platform/pwa.js';
import { initLanguage } from './i18n/index.js';
import { AppUpdateNotice } from './ui/AppUpdate.js';
import { startAppUpdateMonitor } from './platform/appUpdate.js';
import './index.css';

// P21: Preview “View as a guest” – then show nothing from the intermediate memory of the line
initPreview();
// Read in the last seen before drawing – even without a network, the app is immediately there (P10)
// Texts of the active language and the last seen data load in parallel, both before the first paint
void Promise.all([initLanguage(), (preview() ? Promise.resolve() : restorePersisted()).catch(() => {})])
  .catch(() => {})
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
          <AppUpdateNotice />
        </QueryClientProvider>
      </StrictMode>,
    );
  });
registerServiceWorker();
if (import.meta.env.PROD) startAppUpdateMonitor();
