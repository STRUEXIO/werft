import type { RemoteFileDto } from './drives.js';
import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/** Small UTF-8 files are edited in the same filestore and with the same versions. */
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

/* ---------- Package P11: Project filing ---------- */

export interface FolderDto {
  id: string;
  parentId: string | null;
  name: string;
  /** Area (P14) – for top-level folders only, subfolders belong to the area of their folder */
  areaId: string | null;
  version: number;
}

export interface FileDto {
  id: string;
  projectId: string;
  folderId: string | null;
  name: string;
  /** Current version information */
  mime: string;
  size: number;
  versionNumber: number;
  versionCount: number;
  uploaderId: string | null;
  updatedAt: string;
  createdAt: string;
  /** 0.149: Upload time of the current version (after restoration: that of the old version) */
  versionAt?: string;
  /** 0.152 (ADR 0154): Tags of the file (only visible to the person) */
  tagIds?: string[];
  /** 0.149: Path (folder names from above) – only when searching for a project */
  path?: string[];
  /** in the waste bin since... (zero = in the shelf) */
  deletedAt: string | null;
  /** Linked tasks */
  taskIds: string[];
  version: number;
  /** W08: open feedback (roots, not clarified) */
  openComments: number;
  /** W08: approval status of the latest request (zero = none) and to which version it refers */
  approval: { state: 'pending' | 'approved' | 'changes'; versionNumber: number | null } | null;
  /** W08: new for me (new version or third-party feedback since my last opening) */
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

/** W08: Response to a file – bound to a specific version */
export interface FileCommentDto {
  id: string;
  fileId: string;
  versionId: string | null;
  versionNumber: number;
  parentId: string | null;
  authorId: string | null;
  body: string;
  /** ADR 0094: Mark on image/PDF page – point (x/y) or frame (w/h), portions 0–1 of the page */
  anchor: FileCommentAnchorDto | null;
  state: 'open' | 'resolved';
  resolvedBy: string | null;
  resolvedAt: string | null;
  /** derived task (reference); zero if none or not visible */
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
  /** considered version; missing = current */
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
/** “As a task” from a feedback: title checkable, list selectable; file linked, feedback refers back */
/** ADR 0215: `quote` = marked place (otherwise the entire feedback), `reply` = response in the feedback */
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

/** Contents of a folder together with all folders of the project (for path and "Move to...") */
export interface FolderContentDto {
  folders: FolderDto[];
  files: FileDto[];
  /** Are there attachments to tasks or deleted? (only show entry if there is something) */
  attachmentCount: number;
  trashCount: number;
}

/* ---------- 0.149 (ADR 0151): sort, search, narrow ---------- */

export const FILE_SORTS = ['name', 'updated', 'created', 'version', 'type', 'size'] as const;
export type FileSort = (typeof FILE_SORTS)[number];
export const FILE_DATE_BY = ['updated', 'created', 'version'] as const;
export type FileDateBy = (typeof FILE_DATE_BY)[number];

/**
 * An understandable type group. A server (SQL) and interface source: MIME type prefixes, exact MIME types and
 * file extensions. Order = priority; what doesn't fit anywhere is "other".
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

/** File query: the server filters and sorts before the page cut; the address never grants rights */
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
  /** Time zone for the daily boundaries of from/to */
  tz: z.string().max(64).optional(),
  uploader: z.string().max(100).optional(),
  open: z.enum(['1']).optional(),
  approval: z.enum(['pending', 'approved', 'changes', 'none']).optional(),
  new: z.enum(['1']).optional(),
  /** ADR 0335: Links only */
  link: z.enum(['1']).optional(),
  /** 0.152: Tags (IDs, comma separated); `tagMode=all` = all selected, otherwise one of them */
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
  /** Total hits (files) – for “load more” and the number of hits */
  total: number;
  /** Number of hits per type group among the remaining filters (for chips) */
  typeCounts: Partial<Record<FileTypeGroup, number>>;
  /** Upload end of the current version among the other filters (for selection) */
  uploaders: { id: string; n: number }[];
  /** 0.152: Hit number per day among the remaining filters */
  tagCounts?: Record<string, number>;
}

/* ---------- 0.152 (ADR 0154): Tags on files, saved file views ---------- */

export const FILE_TAG_MAX = 200;
export interface FileTagDto {
  id: string;
  name: string;
  /** HEX or zero (neutral) */
  color: string | null;
  /** Public project concept maintained by project management */
  curated: boolean;
  /** visible files with this tag (only what the person is allowed to see) */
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
/** Add/remove tags to one or more files – never “replace all” */
export const fileTagsInput = z
  .object({ opId: opIdSchema, fileIds: z.array(uuidSchema).min(1).max(500), add: z.array(uuidSchema).max(50).default([]), remove: z.array(uuidSchema).max(50).default([]) })
  .refine((v) => v.add.length + v.remove.length > 0, 'Nichts zu ändern.');
export interface FileTagsResultDto {
  changed: number;
  unchanged: number;
  /** unchanged files with reason (no more there, no rights) */
  skipped: { id: string; reason: 'gone' | 'forbidden' }[];
}

/* ---------- 0.153 (ADR 0155): Collective actions ---------- */
const bulkIds = z.array(uuidSchema).min(1).max(500);
export const bulkMoveInput = z.object({ opId: opIdSchema, fileIds: bulkIds, folderId: uuidSchema.nullable(), dryRun: z.boolean().optional(), allowWider: z.boolean().optional(), expectedPlan: z.string().max(64).optional() });
export const bulkTrashInput = z.object({ opId: opIdSchema, fileIds: bulkIds, restore: z.boolean().optional() });
export interface BulkMovePreviewDto {
  /** Files that wander – `newName`: in the destination there is the name already (never silently a version) */
  move: { id: string; name: string; newName: string | null }[];
  /** already there */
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
  /** Recycle bin: scope of current versions */
  bytes?: number;
}

export const FILE_LAYOUTS = ['liste', 'raster'] as const;
export type FileLayout = (typeof FILE_LAYOUTS)[number];
/** Saved file view: filter, sorting, scope and display type (address without folder/file) */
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

/** An attachment to a task – appears in the tray under “To tasks” */
export interface TaskAttachmentEntryDto {
  id: string;
  taskId: string;
  taskTitle: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

/** Result of an upload: new file or new version of a file of the same name in the same folder */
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

/** approval 0.58 F02: Assign feedback to an existing task (zero = solve task) */
export const assignFileCommentTaskInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), taskId: uuidSchema.nullable() });

/** F02: Feedbacks pointing to a task (occasions of the task) – only visible files */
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

/** ADR 0130: PDF preview of an Office version (`none` = no Office file) */
export interface FilePreviewDto {
  versionId: string;
  state: 'none' | 'pending' | 'ready' | 'failed';
  reason: 'unavailable' | 'too_large' | 'encrypted' | 'damaged' | 'timeout' | 'too_many_pages' | null;
  pages: number | null;
  /** Table folders: names of the sheets (the preview shows all of them one after the other) */
  sheets: string[] | null;
}

/**
 * 0.145 (Review 0.139.1, Extension): Move files to another project of the same workspace – with preview
 * (Review)`dryRun`, plan key, readership and explicit confirmation when something is solved.
 */
export const transferFilesInput = z.object({
  opId: opIdSchema,
  fileIds: z.array(uuidSchema).min(1).max(50),
  targetProjectId: uuidSchema,
  /** Folder in the target; zero/missing = top level */
  targetFolderId: uuidSchema.nullable().optional(),
  allowWider: z.boolean().optional(),
  allowLoss: z.boolean().optional(),
  expectedPlan: z.string().max(80).optional(),
  dryRun: z.boolean().optional(),
});
export type TransferFilesInput = z.infer<typeof transferFilesInput>;

export interface FileTransferPreviewDto {
  /** `newName`: in the destination folder there is already the name – the file gets this name (never silently a version) */
  files: { id: string; name: string; newName: string | null; versions: number; comments: number }[];
  /** non-movable: approval, receipt/offer in the budget (belongs to the project) */
  blocked: { id: string; name: string; reason: 'approval' | 'receipt' | 'offer' }[];
  planKey: string;
  wider: boolean;
  /** so many people see the files in the target that they have not seen before (never name) */
  newReaders: number;
  carried: { files: number; versions: number; comments: number; marks: number };
  lost: {
    /** Linking to tasks (file ↔ task) and other links */
    taskLinks: number;
    relations: number;
    pins: number;
    /** Share links (are terminated) */
    shares: number;
    /** Relations in conversation decisions (remain as text) */
    talkRefs: number;
    /** Feedback with resulting/assigned task – the reference is solved */
    derivedTasks: number;
    /** Pages that embed or link the file */
    pages: number;
  };
  confirmLoss: boolean;
  /**
   * 0.152 (ADR 0154): Tags in the target – `mapped` = eponymous term in the target is assigned (same name, please
   * check), `created` = recreated in the target.
   */
  /** R156-01: `notCarried` = present in the target with the same name, but not visible to you there – will not be taken */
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
