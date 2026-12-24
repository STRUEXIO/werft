import type { RemoteFileDto } from './drives.js';
import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/** Kleine UTF-8-Dateien werden im selben Dateispeicher und mit denselben Fassungen bearbeitet. */
import { TEXT_FILE_MAX_BYTES, type TextFileFormat } from '@werft/domain';
export { TEXT_FILE_MAX_BYTES, textFileFormat, type TextFileFormat } from '@werft/domain';
const textContent = z.string().max(TEXT_FILE_MAX_BYTES);
export const createTextFileInput = z.object({
  opId: opIdSchema, folderId: uuidSchema.nullable(),
  name: z.string().trim().min(1).max(255).regex(/^[^/\\\u0000-\u001f]+\.(txt|md)$/i),
  content: textContent,
}).strict();
/** 0.299 (ADR 0306): a link in the files – http(s) only, no credentials in the address */
export const linkUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !!u.hostname;
    } catch {
      return false;
    }
  }, 'Bitte eine Adresse mit https:// oder http:// angeben.');
export const createLinkFileInput = z.object({ opId: opIdSchema, folderId: uuidSchema.nullable(), title: z.string().trim().min(1).max(200), url: linkUrlSchema }).strict();
export const updateLinkFileInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), url: linkUrlSchema }).strict();
export const LINK_FILE_MIME = 'application/internet-shortcut';
export const updateTextFileInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), content: textContent }).strict();
export interface TextFileDto { file: FileDto; format: TextFileFormat; content: string }

/* ---------- Paket P11: Projektablage ---------- */

export interface FolderDto {
  id: string;
  parentId: string | null;
  name: string;
  /** Bereich (P14) – nur für Ordner der obersten Ebene, Unterordner gehören zum Bereich ihres Ordners */
  areaId: string | null;
  version: number;
}

export interface FileDto {
  id: string;
  projectId: string;
  folderId: string | null;
  name: string;
  /** Angaben der aktuellen Fassung */
  mime: string;
  size: number;
  versionNumber: number;
  versionCount: number;
  uploaderId: string | null;
  updatedAt: string;
  createdAt: string;
  /** 0.149: Hochladezeitpunkt der aktuellen Fassung (nach Wiederherstellung: die der alten Fassung) */
  versionAt?: string;
  /** 0.152 (ADR 0154): Tags der Datei (nur für die Person sichtbare) */
  tagIds?: string[];
  /** 0.149: Pfad (Ordnernamen von oben) – nur bei der Projektsuche */
  path?: string[];
  /** im Papierkorb seit … (null = in der Ablage) */
  deletedAt: string | null;
  /** verknüpfte Aufgaben */
  taskIds: string[];
  version: number;
  /** W08: offene Rückmeldungen (Wurzeln, nicht geklärt) */
  openComments: number;
  /** W08: Abnahmestand der neuesten Anfrage (null = keine) und auf welche Fassung er sich bezieht */
  approval: { state: 'pending' | 'approved' | 'changes'; versionNumber: number | null } | null;
  /** W08: für mich neu (neue Fassung oder fremde Rückmeldung seit meinem letzten Öffnen) */
  unread: boolean;
  /** 0.299 (ADR 0306): the entry is a link – target of the current version (http/https) */
  link?: string | null;
  /** ADR 0318: last check of the link address (only when the instance allows fetching links) */
  linkCheck?: LinkCheckDto | null;
  /** ADR 0363: the entry is a file in an external storage service (OneDrive, OpenCloud …) */
  remote?: RemoteFileDto | null;
}

export interface FileCommentAnchorDto {
  page?: number;
  /** ADR 0341: point in time of a video or audio file in seconds (0.1 s); a spot on a video carries it too */
  t?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/** W08: Rückmeldung an einer Datei – an eine bestimmte Fassung gebunden */
export interface FileCommentDto {
  id: string;
  fileId: string;
  versionId: string | null;
  versionNumber: number;
  parentId: string | null;
  authorId: string | null;
  body: string;
  /** ADR 0094: Markierung auf Bild/PDF-Seite – Punkt (x/y) oder Rahmen (w/h), Anteile 0–1 der Seite */
  anchor: FileCommentAnchorDto | null;
  state: 'open' | 'resolved';
  resolvedBy: string | null;
  resolvedAt: string | null;
  /** abgeleitete Aufgabe (Rückverweis); null, wenn keine oder nicht sichtbar */
  task: { id: string; title: string; done: boolean } | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  version: number;
}

const commentBody = z.string().trim().min(1, 'Bitte etwas schreiben.').max(10_000);
export const createFileCommentInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  body: commentBody,
  parentId: uuidSchema.nullable().optional(),
  /** betrachtete Fassung; fehlt = aktuelle */
  versionId: uuidSchema.nullable().optional(),
  anchor: z
    .object({
      page: z.number().int().min(1).max(10_000).optional(),
      t: z.number().min(0).max(360_000).optional(),
      x: z.number().min(0).max(1).optional(),
      y: z.number().min(0).max(1).optional(),
      w: z.number().min(0).max(1).optional(),
      h: z.number().min(0).max(1).optional(),
    })
    .strict()
    .refine((a) => (a.x === undefined) === (a.y === undefined), 'Markierung braucht beide Koordinaten')
    .refine((a) => a.x !== undefined || a.t !== undefined, 'Markierung braucht eine Stelle oder einen Zeitpunkt')
    .refine((a) => a.t === undefined || a.page === undefined, 'Zeitpunkt und Seite passen nicht zusammen')
    .refine((a) => (a.w === undefined) === (a.h === undefined) && (a.w === undefined || a.x !== undefined), 'Rahmen braucht Breite und Höhe')
    .refine((a) => (a.x ?? 0) + (a.w ?? 0) <= 1.0001 && (a.y ?? 0) + (a.h ?? 0) <= 1.0001, 'Markierung liegt außerhalb')
    .transform((a) => (a.t === undefined ? a : { ...a, t: Math.round(a.t * 10) / 10 }))
    .nullable()
    .optional(),
});
export const updateFileCommentInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ body: commentBody, state: z.enum(['open', 'resolved']) }),
});
/** „Als Aufgabe“ aus einer Rückmeldung: Titel prüfbar, Liste wählbar; Datei wird verknüpft, Rückmeldung verweist zurück */
/** ADR 0215: `quote` = markierte Stelle (sonst die ganze Rückmeldung), `reply` = Antwort in der Rückmeldung */
export const fileCommentTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), quote: z.string().trim().min(1).max(5000).optional(), reply: z.boolean().optional() });

export interface FileVersionDto {
  id: string;
  number: number;
  mime: string;
  size: number;
  uploaderId: string | null;
  createdAt: string;
  current: boolean;
  /** 0.299 (ADR 0306): link target of this version */
  link?: string | null;
}

/** Inhalt eines Ordners samt allen Ordnern des Projekts (für Pfad und „Verschieben nach …“) */
export interface FolderContentDto {
  folders: FolderDto[];
  files: FileDto[];
  /** Gibt es Anhänge an Aufgaben bzw. Gelöschtes? (Einstiege nur zeigen, wenn es etwas gibt) */
  attachmentCount: number;
  trashCount: number;
}

/* ---------- 0.149 (ADR 0151): Dateien sortieren, suchen, eingrenzen ---------- */

export const FILE_SORTS = ['name', 'updated', 'created', 'version', 'type', 'size'] as const;
export type FileSort = (typeof FILE_SORTS)[number];
export const FILE_DATE_BY = ['updated', 'created', 'version'] as const;
export type FileDateBy = (typeof FILE_DATE_BY)[number];

/**
 * Verständliche Typgruppen. Eine Quelle für Server (SQL) und Oberfläche: Präfixe des MIME-Typs, genaue MIME-Typen und
 * Dateiendungen. Reihenfolge = Vorrang; was nirgends passt, ist „other“.
 */
export const FILE_TYPE_GROUPS = {
  image: { prefixes: ['image/'], mimes: [], exts: [] },
  pdf: { prefixes: [], mimes: ['application/pdf'], exts: ['pdf'] },
  document: {
    prefixes: [],
    mimes: ['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.oasis.opendocument.text', 'application/rtf', 'text/plain', 'text/markdown'],
    exts: ['doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages'],
  },
  sheet: {
    prefixes: [],
    mimes: ['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.oasis.opendocument.spreadsheet', 'text/csv'],
    exts: ['xls', 'xlsx', 'ods', 'csv', 'numbers'],
  },
  slides: {
    prefixes: [],
    mimes: ['application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.oasis.opendocument.presentation'],
    exts: ['ppt', 'pptx', 'odp', 'key'],
  },
  video: { prefixes: ['video/'], mimes: [], exts: [] },
  audio: { prefixes: ['audio/'], mimes: [], exts: [] },
  archive: { prefixes: [], mimes: ['application/zip', 'application/x-zip-compressed', 'application/x-7z-compressed', 'application/x-tar', 'application/gzip', 'application/x-rar-compressed', 'application/vnd.rar'], exts: ['zip', '7z', 'tar', 'gz', 'rar'] },
} as const satisfies Record<string, { prefixes: readonly string[]; mimes: readonly string[]; exts: readonly string[] }>;
export type FileTypeGroup = keyof typeof FILE_TYPE_GROUPS | 'other';
export const FILE_TYPE_GROUP_KEYS = [...(Object.keys(FILE_TYPE_GROUPS) as (keyof typeof FILE_TYPE_GROUPS)[]), 'other'] as const;

export function fileTypeGroup(mime: string, name: string): FileTypeGroup {
  const m = mime.toLowerCase();
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  for (const [k, g] of Object.entries(FILE_TYPE_GROUPS) as [keyof typeof FILE_TYPE_GROUPS, (typeof FILE_TYPE_GROUPS)[keyof typeof FILE_TYPE_GROUPS]][]) {
    if (g.prefixes.some((p) => m.startsWith(p)) || (g.mimes as readonly string[]).includes(m) || (g.exts as readonly string[]).includes(ext)) return k;
  }
  return 'other';
}

const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .max(500)
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.enum(values as unknown as [T, ...T[]])).max(20));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Abfrage der Ablage: der Server filtert und sortiert vor dem Seitenschnitt; die Adresse verleiht nie Rechte */
export const fileQueryInput = z.object({
  scope: z.enum(['folder', 'project']).default('folder'),
  folder: uuidSchema.optional(),
  sort: z.enum(FILE_SORTS).default('name'),
  dir: z.enum(['asc', 'desc']).default('asc'),
  q: z.string().trim().max(200).optional(),
  type: csv(FILE_TYPE_GROUP_KEYS).optional(),
  dateBy: z.enum(FILE_DATE_BY).default('updated'),
  from: day.optional(),
  to: day.optional(),
  /** Zeitzone für die Tagesgrenzen von from/to */
  tz: z.string().max(64).optional(),
  uploader: z.string().max(100).optional(),
  open: z.enum(['1']).optional(),
  approval: z.enum(['pending', 'approved', 'changes', 'none']).optional(),
  new: z.enum(['1']).optional(),
  /** ADR 0335: nur Links */
  link: z.enum(['1']).optional(),
  /** 0.152: Tags (IDs, kommagetrennt); `tagMode=all` = alle gewählten, sonst einer davon */
  tag: z
    .string()
    .max(2000)
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(uuidSchema).max(50))
    .optional(),
  tagMode: z.enum(['any', 'all']).default('any'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type FileQueryInput = z.infer<typeof fileQueryInput>;

export interface FileQueryResultDto {
  files: FileDto[];
  /** Treffer insgesamt (Dateien) – für „Mehr laden“ und die Trefferzahl */
  total: number;
  /** Trefferzahl je Typgruppe unter den übrigen Filtern (für Chips) */
  typeCounts: Partial<Record<FileTypeGroup, number>>;
  /** Hochladende der aktuellen Fassung unter den übrigen Filtern (für die Auswahl) */
  uploaders: { id: string; n: number }[];
  /** 0.152: Trefferzahl je Tag unter den übrigen Filtern */
  tagCounts?: Record<string, number>;
}

/* ---------- 0.152 (ADR 0154): Tags an Dateien, gespeicherte Datei-Ansichten ---------- */

export const FILE_TAG_MAX = 200;
export interface FileTagDto {
  id: string;
  name: string;
  /** HEX oder null (neutral) */
  color: string | null;
  /** von der Projektleitung gepflegter, öffentlicher Projektbegriff */
  curated: boolean;
  /** sichtbare Dateien mit diesem Tag (nur, was die Person sehen darf) */
  n: number;
  version: number;
}
const tagName = z.string().trim().min(1, 'Bitte einen Namen angeben').max(40);
const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable();
export const createFileTagInput = z.object({ opId: opIdSchema, id: uuidSchema, name: tagName, color: hex.default(null) });
export const updateFileTagInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(1), patch: z.object({ name: tagName.optional(), color: hex.optional(), curated: z.boolean().optional() }).strict() });
export const mergeFileTagInput = z.object({ opId: opIdSchema, into: uuidSchema });
/** Tags an einer oder mehreren Dateien hinzufügen/entfernen – nie „alle ersetzen“ */
export const fileTagsInput = z
  .object({ opId: opIdSchema, fileIds: z.array(uuidSchema).min(1).max(500), add: z.array(uuidSchema).max(50).default([]), remove: z.array(uuidSchema).max(50).default([]) })
  .refine((v) => v.add.length + v.remove.length > 0, 'Nichts zu ändern.');
export interface FileTagsResultDto {
  changed: number;
  unchanged: number;
  /** nicht veränderte Dateien mit Grund (nicht mehr da, keine Rechte) */
  skipped: { id: string; reason: 'gone' | 'forbidden' }[];
}

/* ---------- 0.153 (ADR 0155): Sammelaktionen ---------- */
const bulkIds = z.array(uuidSchema).min(1).max(500);
export const bulkMoveInput = z.object({ opId: opIdSchema, fileIds: bulkIds, folderId: uuidSchema.nullable(), dryRun: z.boolean().optional(), allowWider: z.boolean().optional(), expectedPlan: z.string().max(64).optional() });
export const bulkTrashInput = z.object({ opId: opIdSchema, fileIds: bulkIds, restore: z.boolean().optional() });
export interface BulkMovePreviewDto {
  /** Dateien, die wandern – `newName`: im Ziel gibt es den Namen schon (nie still eine Fassung) */
  move: { id: string; name: string; newName: string | null }[];
  /** liegen schon dort */
  unchanged: number;
  skipped: { id: string; reason: 'gone' | 'forbidden' }[];
  targetPath: string[];
  wider: boolean;
  newReaders: number;
  planKey: string;
}
export interface BulkResultDto {
  changed: number;
  unchanged: number;
  skipped: { id: string; reason: 'gone' | 'forbidden' }[];
  renamed?: { id: string; newName: string }[];
  /** Papierkorb: Umfang der aktuellen Fassungen */
  bytes?: number;
}

export const FILE_LAYOUTS = ['liste', 'raster'] as const;
export type FileLayout = (typeof FILE_LAYOUTS)[number];
/** Gespeicherte Datei-Ansicht: Filter, Sortierung, Geltungsbereich und Darstellungsart (Adresse ohne Ordner/Datei) */
export const fileViewStateSchema = z
  .object({
    suche: z.string().max(200).optional(),
    umfang: z.literal('projekt').optional(),
    typ: z.string().max(200).optional(),
    tag: z.string().max(2000).optional(),
    tagmodus: z.literal('alle').optional(),
    datum: z.enum(FILE_DATE_BY).optional(),
    von: z.string().max(10).optional(),
    bis: z.string().max(10).optional(),
    person: z.string().max(100).optional(),
    offen: z.literal('1').optional(),
    abnahme: z.enum(['pending', 'approved', 'changes', 'none']).optional(),
    neu: z.literal('1').optional(),
    sort: z.enum(FILE_SORTS).optional(),
    dir: z.enum(['asc', 'desc']).optional(),
    layout: z.enum(FILE_LAYOUTS).optional(),
    ordner: uuidSchema.optional(),
  })
  .strict();
export type FileViewState = z.infer<typeof fileViewStateSchema>;

/** Ein Anhang an einer Aufgabe – erscheint in der Ablage unter „An Aufgaben“ */
export interface TaskAttachmentEntryDto {
  id: string;
  taskId: string;
  taskTitle: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

/** Ergebnis eines Hochladens: neue Datei oder neue Fassung einer gleichnamigen Datei im selben Ordner */
export interface FileUploadResultDto {
  file: FileDto;
  newVersion: boolean;
}

const fileName = z.string().trim().min(1).max(200);
export const createFolderInput = z.object({ opId: opIdSchema, name: z.string().trim().min(1).max(120), parentId: uuidSchema.nullable().optional(), areaId: uuidSchema.nullable().optional() });
export const updateFolderInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ name: z.string().trim().min(1).max(120), parentId: uuidSchema.nullable() }),
});
export const updateFileInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ name: fileName, folderId: uuidSchema.nullable() }),
});
export const fileLinkInput = z.object({ opId: opIdSchema, taskId: uuidSchema, on: z.boolean() });

/** Abnahme 0.58 F02: Rückmeldung einer bestehenden Aufgabe zuordnen (null = Zuordnung lösen) */
export const assignFileCommentTaskInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), taskId: uuidSchema.nullable() });

/** F02: Rückmeldungen, die auf eine Aufgabe zeigen (Anlässe der Aufgabe) – nur sichtbare Dateien */
export interface TaskFeedbackDto {
  id: string;
  fileId: string;
  folderId: string | null;
  fileName: string;
  versionNumber: number;
  /** ADR 0340: the marked spot (image or PDF page) and the version it refers to – shown as a small plan in the task */
  anchor: FileCommentAnchorDto | null;
  versionId: string | null;
  /** MIME type of that version (images get a preview with the pin) */
  mime: string | null;
  excerpt: string;
  state: 'open' | 'resolved';
  authorId: string | null;
  createdAt: string;
}

/** ADR 0130: PDF-Vorschau einer Office-Fassung (`none` = keine Office-Datei) */
export interface FilePreviewDto {
  versionId: string;
  state: 'none' | 'pending' | 'ready' | 'failed';
  reason: 'unavailable' | 'too_large' | 'encrypted' | 'damaged' | 'timeout' | 'too_many_pages' | null;
  pages: number | null;
  /** Tabellenmappen: Namen der Blätter (die Vorschau zeigt alle nacheinander) */
  sheets: string[] | null;
}

/**
 * 0.145 (Nachprüfung 0.139.1, Ausbau): Dateien in ein anderes Projekt derselben Arbeitsgruppe verschieben – mit
 * Vorschau (`dryRun`), Plan-Schlüssel, Leserkreis und ausdrücklicher Bestätigung, wenn etwas gelöst wird.
 */
export const transferFilesInput = z.object({
  opId: opIdSchema,
  fileIds: z.array(uuidSchema).min(1).max(50),
  targetProjectId: uuidSchema,
  /** Ordner im Ziel; null/fehlt = oberste Ebene */
  targetFolderId: uuidSchema.nullable().optional(),
  allowWider: z.boolean().optional(),
  allowLoss: z.boolean().optional(),
  expectedPlan: z.string().max(80).optional(),
  dryRun: z.boolean().optional(),
});
export type TransferFilesInput = z.infer<typeof transferFilesInput>;

export interface FileTransferPreviewDto {
  /** `newName`: im Zielordner gibt es den Namen schon – die Datei bekommt diesen Namen (nie still eine Fassung) */
  files: { id: string; name: string; newName: string | null; versions: number; comments: number }[];
  /** nicht verschiebbar: Abnahme, Beleg/Angebot im Budget (gehören zum Projekt) */
  blocked: { id: string; name: string; reason: 'approval' | 'receipt' | 'offer' }[];
  planKey: string;
  wider: boolean;
  /** so viele Personen sehen die Dateien im Ziel, die sie vorher nicht gesehen haben (Namen nie) */
  newReaders: number;
  carried: { files: number; versions: number; comments: number; marks: number };
  lost: {
    /** Verknüpfungen mit Aufgaben (Datei ↔ Aufgabe) und andere Verknüpfungen */
    taskLinks: number;
    relations: number;
    pins: number;
    /** Freigabelinks (werden beendet) */
    shares: number;
    /** Bezüge in Gesprächsentscheidungen (bleiben als Text) */
    talkRefs: number;
    /** Rückmeldungen mit daraus entstandener/zugeordneter Aufgabe – der Bezug wird gelöst */
    derivedTasks: number;
    /** Seiten, die die Datei einbetten oder verlinken */
    pages: number;
  };
  confirmLoss: boolean;
  /**
   * 0.152 (ADR 0154): Tags im Ziel – `mapped` = gleichnamiger Begriff im Ziel wird zugeordnet (gleicher Name, bitte
   * prüfen), `created` = im Ziel neu angelegt. Verloren geht kein Tag.
   */
  /** R156-01: `notCarried` = im Ziel gleichnamig vorhanden, für dich dort aber nicht sichtbar – wird nicht mitgenommen */
  tags?: { mapped: string[]; created: string[]; notCarried?: string[] };
}

export interface FileTransferResultDto {
  moved: number;
}

/** Checked direct folder moves; target snapshots also guard the inverse operation. */
export const moveIntoFolderInput = /* @__PURE__ */ (() => z.object({
  opId:opIdSchema,expectedVersion:z.number().int().positive(),sourceFolderId:uuidSchema.nullable(),sourceAreaId:uuidSchema.nullable(),
  folderId:uuidSchema.nullable(),targetVersion:z.number().int().positive().nullable(),targetAreaId:uuidSchema.nullable(),
}).strict().refine(x=>(x.folderId===null)===(x.targetVersion===null),{message:'Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.'}))();

export interface FolderMoveResult { id:string;version:number;folderId:string|null;areaId:string|null }

export type LinkCheckReason = 'gone' | 'status' | 'dns' | 'timeout' | 'refused' | 'tls' | 'blocked' | 'error';
/** ADR 0318: result of checking a link address */
export interface LinkCheckDto {
  ok: boolean;
  /** HTTP status of the last answer (null: no answer – name unknown, timeout, refused) */
  status: number | null;
  /** gone (404/410) · status (other error answer) · dns · timeout · refused · tls · blocked (internal address) · error */
  reason: LinkCheckReason | null;
  checkedAt: string;
  /** first failed check of the current run of failures */
  brokenSince: string | null;
}
export const linkTitleInput = z.object({ url: linkUrlSchema }).strict();
export interface LinkTitleDto {
  title: string | null;
}
export interface LinkLookupDto {
  enabled: boolean;
}
export const linkLookupInput = z.object({ opId: opIdSchema, enabled: z.boolean() }).strict();
