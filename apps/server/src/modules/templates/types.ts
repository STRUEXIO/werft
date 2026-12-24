import type { DuplicateInclude } from '@werft/contracts';
import type { Tx } from '../../platform/db/index.js';
import type { Access } from '../access/service.js';

/**
 * Common state of a copy operation (P17) Each module copies its own tables via an exported `copy…`-function and
 * carries new IDs in `maps` a – so the module boundaries are maintained.
 */
export interface CopyRun {
  tx: Tx;
  from: string;
  to: string;
  workspaceId: string;
  actorId: string;
  /** what the acting person sees in the source project – only that is copied */
  access: Access;
  include: DuplicateInclude;
  /** Modify dates (days); 0 = unchanged */
  shiftDays: number;
  maps: {
    status: Map<string, string>;
    label: Map<string, string>;
    area: Map<string, string>;
    list: Map<string, string>;
    section: Map<string, string>;
    task: Map<string, string>;
    folder: Map<string, string>;
    /** Audit F02: for shortcuts file ↔ task */
    file: Map<string, string>;
    page: Map<string, string>;
    /** ADR 0072: Dates (for shortcuts) */
    event: Map<string, string>;
    /** P18: new ID and species by field */
    field: Map<string, { id: string; kind: string }>;
    /** ADR 0093: Objectives/Risks (for action links) */
    goal: Map<string, string>;
    /** ADR 0116: Budget items (for cost links) */
    budget: Map<string, string>;
    risk: Map<string, string>;
    /** ADR 0100: Forms (for A01/A09 rules) */
    form: Map<string, string>;
  };
  /** Source is a template: structure yes, amounts never (ADR 0087) */
  fromTemplate?: boolean;
  /** Persons in the new project (for responsible persons and teams) */
  members: Set<string>;
  /** Retrieve new files – remove them again in the event of errors */
  stored: string[];
}

export const newMaps = (): CopyRun['maps'] => ({
  status: new Map(),
  label: new Map(),
  area: new Map(),
  list: new Map(),
  section: new Map(),
  task: new Map(),
  folder: new Map(),
  file: new Map(),
  event: new Map(),
  page: new Map(),
  field: new Map(),
  goal: new Map(),
  budget: new Map(),
  risk: new Map(),
  form: new Map(),
});

/** Insert in packages (Parameter limit of PostgreSQL) */
export async function chunked<T>(items: T[], size: number, fn: (part: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size));
}
