import { Layers3 } from 'lucide-react';

/** Common function symbol for workspaces, regardless of their own brand. */
export function WorkspaceSymbol({ className = 'size-4' }: { className?: string }) {
  return <Layers3 className={className} aria-hidden />;
}
