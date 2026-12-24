import type { DuplicateInclude } from '@werft/contracts';
import type { Tx } from '../../platform/db/index.js';
import type { Access } from '../access/service.js';

/**
 * Gemeinsamer Zustand eines Kopiervorgangs (P17). Jedes Modul kopiert seine eigenen Tabellen über eine exportierte
 * `copy…`-Funktion und trägt neue IDs in `maps` ein – so bleiben die Modulgrenzen gewahrt.
 */
export interface CopyRun {
  tx: Tx;
  from: string;
  to: string;
  workspaceId: string;
  actorId: string;
  /** was die handelnde Person im Quellprojekt sieht – nur das wird kopiert */
  access: Access;
  include: DuplicateInclude;
  /** Termine verschieben (Tage); 0 = unverändert */
  shiftDays: number;
  maps: {
    status: Map<string, string>;
    label: Map<string, string>;
    area: Map<string, string>;
    list: Map<string, string>;
    section: Map<string, string>;
    task: Map<string, string>;
    folder: Map<string, string>;
    /** Audit F02: für Verknüpfungen Datei ↔ Aufgabe */
    file: Map<string, string>;
    page: Map<string, string>;
    /** ADR 0072: Termine (für Verknüpfungen) */
    event: Map<string, string>;
    /** P18: neue ID und Art je Feld */
    field: Map<string, { id: string; kind: string }>;
    /** ADR 0093: Ziele/Risiken (für Maßnahmen-Verknüpfungen) */
    goal: Map<string, string>;
    /** ADR 0116: Budgetpositionen (für Kosten-Verknüpfungen) */
    budget: Map<string, string>;
    risk: Map<string, string>;
    /** ADR 0100: Formulare (für A01/A09-Regeln) */
    form: Map<string, string>;
  };
  /** Quelle ist eine Vorlage: Struktur ja, Beträge nie (ADR 0087) */
  fromTemplate?: boolean;
  /** Personen im neuen Projekt (für Zuständige und Teams) */
  members: Set<string>;
  /** neu abgelegte Dateien – bei Fehlern wieder entfernen */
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

/** In Paketen einfügen (Parameter-Grenze von PostgreSQL) */
export async function chunked<T>(items: T[], size: number, fn: (part: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size));
}
