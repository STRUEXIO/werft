import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BrandingDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { WorkspaceSymbol } from '../../ui/WorkspaceSymbol.js';

/** Nur die Marke dieser Arbeitsgruppe; Instanz-Logos identifizieren keine einzelne Arbeitsgruppe. */
export function WorkspaceMark({ workspaceId, size = 'size-8' }: { workspaceId: string; size?: 'size-6' | 'size-8' | 'size-10' }) {
  const url = `/api/appearance/workspace/${workspaceId}`;
  // Gleicher Cache wie Gestaltung und Lobby: mehrere Erkennungsflächen teilen eine Abfrage.
  const q = useQuery({ queryKey: ['appearance', url], queryFn: () => api.get<BrandingDto>(url) });
  const src = q.data?.branding.workspaceIcon ?? q.data?.branding.logo ?? null;
  return <MarkImage key={src} src={src} size={size} />;
}

function MarkImage({ src, size }: { src: string | null; size: string }) {
  const [usable, setUsable] = useState(false);
  return (
    <span aria-hidden data-workspace-mark={usable ? 'logo' : 'symbol'} className={`relative grid ${size} shrink-0 place-items-center overflow-hidden rounded-lg ${usable ? 'bg-white' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}`}>
      {!usable && <WorkspaceSymbol className={size === 'size-6' ? 'size-4' : 'size-5'} />}
      {src && <img src={src} alt="" decoding="async" onLoad={e => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setUsable(w > 0 && h > 0 && w / h >= 2 / 3 && w / h <= 1.5); }} onError={() => setUsable(false)} className={`absolute inset-0 size-full object-contain p-1 ${usable ? '' : 'invisible'}`} />}
    </span>
  );
}
