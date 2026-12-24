import { and, eq, inArray, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { JSONContent } from '@tiptap/core';
import { schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';
import { jsonToHtml, jsonToState, jsonToText, pageRefsOf, stateToJson } from './richtext.js';
import { syncPageRefs } from './service.js';

const { docPage, docContent, docAsset } = schema;
const ASSET = /^\/api\/doc-assets\/([0-9a-f-]{36})$/;

/**
 * Seiten (sichtbare, Baum) mit Inhalt. Bilder werden mitkopiert (neue Adresse im Inhalt), Links auf Aufgaben zeigen
 * auf die kopierten Aufgaben; Kommentarmarken, Kommentare und Versionen kommen nicht mit.
 */
export async function copyPages(run: CopyRun) {
  if (!run.include.pages) return;
  const pages = (await run.tx.select().from(docPage).where(and(eq(docPage.projectId, run.from), isNull(docPage.archivedAt)))).filter((p) => run.access.sees(p.areaId));
  const keep = pages.filter((p) => !p.parentId || pages.some((x) => x.id === p.parentId));
  for (const p of keep) run.maps.page.set(p.id, randomUUID());
  const done = new Set<string>();
  while (done.size < keep.length) {
    const next = keep.filter((p) => !done.has(p.id) && (!p.parentId || done.has(p.parentId)));
    if (!next.length) break;
    await run.tx.insert(docPage).values(
      next.map((p) => ({
        id: run.maps.page.get(p.id)!,
        workspaceId: run.workspaceId,
        projectId: run.to,
        parentId: p.parentId ? run.maps.page.get(p.parentId)! : null,
        title: p.title,
        noteDate: p.noteDate,
        tags: p.tags,
        icon: p.icon,
        color: p.color,
        areaId: p.parentId ? null : mapArea(run, p.areaId),
        position: p.position,
        createdBy: run.actorId,
        updatedBy: run.actorId,
      })),
    );
    next.forEach((p) => done.add(p.id));
  }
  if (!keep.length) return;
  const contents = await run.tx.select().from(docContent).where(and(eq(docContent.projectId, run.from), inArray(docContent.pageId, keep.map((p) => p.id))));
  const assets = new Map((await run.tx.select().from(docAsset).where(eq(docAsset.projectId, run.from))).map((a) => [a.id, a]));
  for (const c of contents) {
    const newPage = run.maps.page.get(c.pageId)!;
    const copied = new Map<string, string>();
    const rewrite = async (n: JSONContent): Promise<JSONContent> => {
      let out: JSONContent = { ...n };
      // ADR 0129: Einbettungen zeigen auf die Kopie (Liste, Datei, Termin) – ohne Gegenstück entfallen sie (Insel)
      if (n.type === 'werftEmbed') {
        const kind = String(n.attrs?.kind);
        if (kind === 'budget') return out;
        const map = kind === 'tasks' ? run.maps.list : kind === 'file' ? run.maps.file : kind === 'event' ? run.maps.event : null;
        const ref = map?.get(String(n.attrs?.ref));
        return ref ? { ...out, attrs: { ...n.attrs, ref } } : { type: 'paragraph' };
      }
      // ADR 0136: Seitenverweise zeigen auf die kopierte Seite; ohne Gegenstück bleibt ein neutraler Hinweis
      if (n.type === 'werftPageLink') {
        const to = run.maps.page.get(String(n.attrs?.pageId));
        return to ? { type: 'werftPageLink', attrs: { pageId: to } } : { type: 'text', text: 'Verweis auf eine nicht kopierte Notiz' };
      }
      if ((n.type === 'image' || n.type === 'video') && typeof n.attrs?.src === 'string') {
        const m = ASSET.exec(n.attrs.src);
        const a = m ? assets.get(m[1]!) : undefined;
        if (a) {
          let id = copied.get(a.id);
          if (!id) {
            id = randomUUID();
            const key = `${run.workspaceId}/${id}`;
            if (await storage.copy(a.storageKey, key)) {
              run.stored.push(key);
              await run.tx.insert(docAsset).values({ id, workspaceId: run.workspaceId, projectId: run.to, pageId: newPage, mime: a.mime, size: a.size, storageKey: key, uploaderId: run.actorId });
              copied.set(a.id, id);
            } else id = undefined;
          }
          out = id ? { ...out, attrs: { ...n.attrs, src: `/api/doc-assets/${id}` } } : { type: 'paragraph' };
        }
      }
      if (n.marks) {
        out.marks = n.marks
          .filter((mk) => mk.type !== 'comment')
          .map((mk) => (mk.type === 'link' && typeof mk.attrs?.href === 'string' ? { ...mk, attrs: { ...mk.attrs, href: relink(run, mk.attrs.href) } } : mk));
        if (!out.marks.length) delete out.marks;
      }
      if (n.content) {
        const kids: JSONContent[] = [];
        for (const k of n.content) kids.push(await rewrite(k)); // nacheinander: eine Transaktion, Bild nur einmal kopieren
        out.content = kids;
      }
      return out;
    };
    const json = await rewrite(stateToJson(c.state));
    await run.tx.insert(docContent).values({ pageId: newPage, projectId: run.to, docId: randomUUID(), state: Buffer.from(jsonToState(json)), html: jsonToHtml(json), text: jsonToText(json) });
    await syncPageRefs(run.tx, run.to, newPage, pageRefsOf(json));
  }
}

/** Link auf eine Aufgabe des Quellprojekts → auf die kopierte Aufgabe (oder das neue Projekt) */
function relink(run: CopyRun, href: string): string {
  const m = /^\/p\/([0-9a-f-]{36})(?:\?aufgabe=([0-9a-f-]{36}))?$/.exec(href);
  if (!m || m[1] !== run.from) return href;
  const task = m[2] ? run.maps.task.get(m[2]) : undefined;
  return task ? `/p/${run.to}?aufgabe=${task}` : `/p/${run.to}`;
}
