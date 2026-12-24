/*
 * ADR 0329: the context around a task for „@KI“ – what is linked to it (notes with their text, files with their text,
 * dates, topics, decisions), its attachments, its parent task, and which other tasks hang on the same note or file.
 * Only items every reader of the answer sees (checked by the caller's `seen`). Texts are cut to fit one request.
 */
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { LinkKind } from '@werft/contracts';
import { db, schema as s } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { toText } from '../../platform/office.js';
import { forDownload } from '../files/service.js';

const clip = (t: string | null | undefined, n: number) => (t ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
type Ref = { kind: LinkKind; id: string };

/** text of a stored file (cached per storage key – versions never change) */
const cache = new Map<string, string>();
export async function storedText(storageKey: string, name: string, limit: number): Promise<string> {
  let t = cache.get(storageKey);
  if (t === undefined) {
    try {
      const bytes = await storage.readAll(storageKey);
      const r = await toText(new Uint8Array(bytes), name, 60_000);
      t = r.ok ? r.text : '';
    } catch {
      t = '';
    }
    cache.set(storageKey, t);
    if (cache.size > 40) cache.delete(cache.keys().next().value!);
  }
  return t.slice(0, limit);
}

export async function fileText(projectId: string, fileId: string, name: string, limit: number): Promise<string> {
  const stored = await forDownload(projectId, fileId);
  return stored ? storedText(stored.storageKey, name, limit) : '';
}

/** Items linked with this one (both directions), without people data */
export async function linkedRefs(projectId: string, ref: Ref): Promise<Ref[]> {
  const rows = await db
    .select({ aKind: s.contentLink.aKind, aId: s.contentLink.aId, bKind: s.contentLink.bKind, bId: s.contentLink.bId })
    .from(s.contentLink)
    .where(and(eq(s.contentLink.projectId, projectId), or(and(eq(s.contentLink.aKind, ref.kind), eq(s.contentLink.aId, ref.id)), and(eq(s.contentLink.bKind, ref.kind), eq(s.contentLink.bId, ref.id)))));
  const out: Ref[] = rows.map((x) => (x.aKind === ref.kind && x.aId === ref.id ? { kind: x.bKind, id: x.bId } : { kind: x.aKind, id: x.aId }));
  // files and tasks are linked through the file store (file_link)
  if (ref.kind === 'task') for (const f of await db.select({ id: s.fileLink.fileId }).from(s.fileLink).where(and(eq(s.fileLink.projectId, projectId), eq(s.fileLink.taskId, ref.id)))) out.push({ kind: 'file', id: f.id });
  if (ref.kind === 'file') for (const t of await db.select({ id: s.fileLink.taskId }).from(s.fileLink).where(and(eq(s.fileLink.projectId, projectId), eq(s.fileLink.fileId, ref.id)))) out.push({ kind: 'task', id: t.id });
  return out.filter((x) => !['contact', 'shift', 'comment', 'budget'].includes(x.kind));
}

/** Short text of one item for the AI (page and file with content) */
export async function itemText(projectId: string, r: Ref, limit: number): Promise<{ label: string; text: string } | null> {
  if (r.kind === 'page') {
    const [p] = await db.select({ title: s.docPage.title, text: s.docContent.text }).from(s.docPage).leftJoin(s.docContent, eq(s.docContent.pageId, s.docPage.id)).where(and(eq(s.docPage.id, r.id), eq(s.docPage.projectId, projectId)));
    return p ? { label: `Notiz „${clip(p.title, 200)}“`, text: clip(p.text, limit) } : null;
  }
  if (r.kind === 'file') {
    const [f] = await db.select({ name: s.file.name, deleted: s.file.deletedAt }).from(s.file).where(and(eq(s.file.id, r.id), eq(s.file.projectId, projectId)));
    if (!f || f.deleted) return null;
    const text = await fileText(projectId, r.id, f.name, limit);
    return { label: `Datei „${clip(f.name, 200)}“`, text: text || '(Inhalt nicht lesbar)' };
  }
  if (r.kind === 'event') {
    const [e] = await db.select().from(s.projectEvent).where(and(eq(s.projectEvent.id, r.id), eq(s.projectEvent.projectId, projectId)));
    return e ? { label: `Termin „${clip(e.title, 200)}“`, text: [`Wann: ${e.startDay ?? '?'}${e.endDay && e.endDay !== e.startDay ? ` bis ${e.endDay}` : ''}`, e.location ? `Ort: ${clip(e.location, 200)}` : '', e.cancelledAt ? 'abgesagt' : '', e.notes ? `Notizen: ${clip(e.notes, 800)}` : ''].filter(Boolean).join('\n') } : null;
  }
  if (r.kind === 'topic') {
    const [t] = await db.select().from(s.talkTopic).where(and(eq(s.talkTopic.id, r.id), eq(s.talkTopic.projectId, projectId), isNull(s.talkTopic.deletedAt)));
    if (!t) return null;
    const posts = await db.select({ body: s.talkPost.body }).from(s.talkPost).where(and(eq(s.talkPost.topicId, t.id), isNull(s.talkPost.deletedAt))).limit(10);
    return { label: `Thema „${clip(t.title, 200)}“${t.resolvedAt ? ' (erledigt)' : ''}`, text: clip([t.body, ...posts.map((p) => `- ${p.body}`)].join('\n').replace(/<@[^>]+>/g, '@…'), limit) };
  }
  if (r.kind === 'decision') {
    const [d] = await db.select().from(s.decisionRequest).where(and(eq(s.decisionRequest.id, r.id), eq(s.decisionRequest.projectId, projectId)));
    return d ? { label: `Entscheidung „${clip(d.question, 200)}“ (${d.state})`, text: clip(d.context, limit) } : null;
  }
  if (r.kind === 'task') {
    const [t] = await db.select({ title: s.task.title, description: s.task.description, done: s.task.completedAt, due: s.task.dueDate }).from(s.task).where(and(eq(s.task.id, r.id), eq(s.task.projectId, projectId)));
    return t ? { label: `Aufgabe „${clip(t.title, 200)}“${t.done ? ' (erledigt)' : ''}${t.due ? ` fällig ${t.due}` : ''}`, text: clip(t.description, Math.min(limit, 800)) } : null;
  }
  return null;
}

/**
 * The context block for a task: linked items with text, attachments, parent task, and sibling tasks on the same note
 * or file. `seen` returns which of the given refs every reader sees (`kind:id`), or null when there are no other readers.
 */
export async function taskContext(projectId: string, taskId: string, seen: (ids: string[]) => Promise<Set<string> | null>, budget = 24_000): Promise<string> {
  const [t] = await db.select({ parentId: s.task.parentId }).from(s.task).where(eq(s.task.id, taskId));
  const refs = await linkedRefs(projectId, { kind: 'task', id: taskId });
  if (t?.parentId) refs.unshift({ kind: 'task', id: t.parentId });
  const ok = refs.length ? await seen([...new Set(refs.map((r) => r.id))]) : null;
  const visible = refs.filter((r) => !ok || ok.has(`${r.kind}:${r.id}`)).slice(0, 10);
  const parts: string[] = [];
  let left = budget;
  // notes and files first – they carry the content
  const order = (k: string) => (k === 'page' || k === 'file' ? 0 : k === 'task' ? 2 : 1);
  for (const r of [...visible].sort((a, b) => order(a.kind) - order(b.kind))) {
    if (left < 300) break;
    const it = await itemText(projectId, r, r.kind === 'page' || r.kind === 'file' ? Math.min(left, 10_000) : 800);
    if (!it) continue;
    const head = r.kind === 'task' && r.id === t?.parentId ? `Übergeordnete ${it.label}` : `Verknüpft: ${it.label}`;
    let block = `${head}${it.text ? `\n${it.text}` : ''}`;
    // other tasks hanging on the same note or file (e.g. one note split into several tasks)
    if (r.kind === 'page' || r.kind === 'file') {
      const sib = (await linkedRefs(projectId, r)).filter((x) => x.kind === 'task' && x.id !== taskId);
      const sibOk = sib.length ? await seen(sib.map((x) => x.id)) : null;
      const shown = sib.filter((x) => !sibOk || sibOk.has(`task:${x.id}`)).slice(0, 15);
      if (shown.length) {
        const rows = await db.select({ title: s.task.title, done: s.task.completedAt, number: s.task.number, key: s.project.key }).from(s.task).innerJoin(s.project, eq(s.project.id, s.task.projectId)).where(inArray(s.task.id, shown.map((x) => x.id)));
        block += `\nWeitere Aufgaben, die mit dieser ${r.kind === 'page' ? 'Notiz' : 'Datei'} verknüpft sind: ${rows.map((x) => `${x.key ? `${x.key}-${x.number} ` : ''}„${clip(x.title, 160)}“${x.done ? ' (erledigt)' : ''}`).join('; ')}`;
      }
    }
    parts.push(block);
    left -= block.length;
  }
  // attachments of the task itself (same visibility as the task)
  const files = await db.select({ name: s.attachment.name, key: s.attachment.storageKey }).from(s.attachment).where(and(eq(s.attachment.taskId, taskId), isNull(s.attachment.deletedAt))).limit(5);
  for (const f of files) {
    if (left < 300) break;
    const text = await storedText(f.key, f.name, Math.min(left, 8000));
    const block = `Anhang „${clip(f.name, 200)}“${text ? `\n${text}` : ' (Inhalt nicht lesbar)'}`;
    parts.push(block);
    left -= block.length;
  }
  return parts.join('\n\n');
}
