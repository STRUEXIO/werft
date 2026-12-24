import type { CSSProperties } from 'react';
import type { TaskStatusDto, StatusDisplay, ColumnColorMode } from '@werft/contracts';
import { SymbolIcon } from '../../ui/SymbolIcon.js';
export default function StatusBadge({status,mode='both',header=false,colorMode='column'}: {status?: Pick<TaskStatusDto,'name'|'color'|'icon'>; mode?: StatusDisplay; header?: boolean; colorMode?: ColumnColorMode}) {
 if (!status || mode==='none') return null;
 const iconColor = !header || colorMode==='icon' || colorMode==='both';
 const titleColor = header && (colorMode==='title' || colorMode==='both');
 return <span data-status-badge={mode} title={status.name} aria-label={status.name} className={header ? 'inline-flex max-w-full items-center gap-2 align-middle' : 'inline-flex max-w-32 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium align-middle text-zinc-800 sm:max-w-48 dark:text-zinc-100'} style={{'--symbol-color': status.color ?? 'currentColor', backgroundColor:!header && status.color ? `color-mix(in srgb, ${status.color} 18%, transparent)` : undefined, borderLeft:!header && status.color ? `3px solid ${status.color}` : undefined} as CSSProperties}>
 {mode!=='title' && <span className={iconColor && status.color ? 'symbol-tone' : undefined}><SymbolIcon name={status.icon} /></span>}{mode!=='icon' && <span className={titleColor && status.color ? 'symbol-tone truncate' : 'truncate'}>{status.name}</span>}</span>;
}
