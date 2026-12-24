import { createContext, useContext, lazy, Suspense } from 'react';
import type { TaskStatusDto, StatusDisplay, ColumnColorMode } from '@werft/contracts';
const Badge = lazy(() => import('./StatusBadgeContent.js'));
export const StatusContext = createContext<TaskStatusDto[]>([]);
export function StatusBadge(props: {status?:Pick<TaskStatusDto,'name'|'color'|'icon'>;mode?:StatusDisplay;header?:boolean;colorMode?:ColumnColorMode}) { return <Suspense fallback={<span>{props.mode==='icon' ? '○' : props.status?.name}</span>}><Badge {...props}/></Suspense>; }
export function TaskStatusBadge({id,mode}: {id:string; mode:StatusDisplay}) { const statuses=useContext(StatusContext); return <StatusBadge status={statuses.find(s=>s.id===id)} mode={mode} />; }
