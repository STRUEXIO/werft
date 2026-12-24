import { createContext, useContext } from 'react';
import type { InsightStyle } from '@werft/contracts';

/** ADR 0247: effective look of the insight strips in the open project (instance → workspace → team → project). */
export const InsightStyleContext = createContext<InsightStyle>('dark');
export const useInsightStyle = () => useContext(InsightStyleContext);
export const ProjectCoverContext = createContext<{ url: string | null; focus: number } | undefined>(undefined);
export const useProjectCover = () => useContext(ProjectCoverContext);
