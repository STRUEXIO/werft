/* Plan eines Imports (aus KaBa übernommen): formatunabhängig, Schlüssel statt IDs */
import type { ColorValue } from '../colors.js';

export interface ImportMember {
  key: string;
  name: string;
  username: string;
}

export interface ImportCard {
  key: string;
  columnKey: string;
  title: string;
  /** Markdown aus Trello */
  description: string;
  attachments: { name: string; url: string }[];
  labelKeys: string[];
  memberKeys: string[];
  dueAt: string | null;
  startAt: string | null;
  /** Termine ohne Uhrzeit (Text- und CSV-Import) */
  allDay?: boolean;
  completed: boolean;
  archived: boolean;
  createdAt: string | null;
  checklist: { text: string; done: boolean }[];
  comments: { authorKey: string | null; authorName: string; text: string; at: string | null }[];
  /** 0–4 (Tabellen-Import, z. B. Planner) */
  priority?: number;
  /** 0.71: wartet auf diese Karten (Schlüssel im Plan; Asana/Jira) */
  dependsOn?: string[];
}

export interface ImportPlan {
  title: string;
  description: string;
  columns: { key: string; title: string }[];
  labels: { key: string; name: string; color: ColorValue }[];
  members: ImportMember[];
  cards: ImportCard[];
}

