import { Layers3 } from 'lucide-react';

/** Gemeinsames Funktionssymbol für Arbeitsgruppen, unabhängig von deren eigener Marke. */
export function WorkspaceSymbol({ className = 'size-4' }: { className?: string }) {
  return <Layers3 className={className} aria-hidden />;
}
