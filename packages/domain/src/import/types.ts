/* Plan of an import (taken from KaBa): format-independent, keys instead of IDs */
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
  /** Markdown from Trello */
  description: string;
  attachments: { name: string; url: string }[];
  labelKeys: string[];
  memberKeys: string[];
  dueAt: string | null;
  startAt: string | null;
  /** Dates without time (text and CSV import) */
  allDay?: boolean;
  completed: boolean;
  archived: boolean;
  createdAt: string | null;
  checklist: { text: string; done: boolean }[];
  comments: { authorKey: string | null; authorName: string; text: string; at: string | null }[];
  /** 0–4 (table import, e.g. planner) */
  priority?: number;
  /** 0.71: waiting for these cards (keys in the plan; Asana/Jira) */
  dependsOn?: string[];
  externalId?: string;
  parentKey?: string;
}

export interface ImportPlan {
  title: string;
  description: string;
  columns: { key: string; title: string }[];
  labels: { key: string; name: string; color: ColorValue }[];
  members: ImportMember[];
  cards: ImportCard[];
}

