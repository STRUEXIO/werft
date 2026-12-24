import { and, eq, inArray } from 'drizzle-orm';
import { zipSync, strToU8 } from 'fflate';
import type { DescriptionNode } from '@werft/domain';
import { richHtml, xml } from './render.js';
import type { JournalEntryDto, LinkedItemDto } from '@werft/contracts';
import { db, schema } from '../../platform/db/index.js';
import { config } from '../../app/config.js';
import { unprocessable } from '../../app/errors.js';
import type { JournalCtx } from './policy.js';
import { list, type JournalFilters } from './repository.js';

export const kindNames: Record<string, string> = { test: 'Test', insight: 'Erkenntnis', quote: 'Zitat', update: 'Update', email: 'E-Mail', meeting: 'Besprechung', call: 'Telefonat', decision: 'Entscheidung', issue: 'Fehlermeldung' };
export type ExportOptions = JournalFilters & { archived?: string; order?: string; detail?: string; images?: string };
const when = (value: string) => new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: config.timeZone }).format(new Date(value));
const day = (value: string) => value.split('-').reverse().join('.');
const base = () => config.publicUrl.replace(/\/$/, '');
function href(pid: string, x: Pick<LinkedItemDto, 'kind' | 'id' | 'taskId'>) {
  if (x.kind === 'comment' && x.taskId) return `${base()}/p/${pid}?aufgabe=${x.taskId}&aufgabenbereich=kommentare#kommentar-${x.id}`;
  if (x.kind === 'approval') return `${base()}/p/${pid}/freigaben#abnahme-${x.id}`;
  const routes: Record<string, [string, string]> = { task: ['', 'aufgabe'], page: ['/notizen', 'seite'], file: ['/dateien', 'datei'], topic: ['/gespraeche', 'thema'], intake: ['/eingang', 'vorgang'], event: ['/termine', 'termin'], decision: ['/freigaben', 'entscheidung'], goal: ['/ziele', 'ziel'], risk: ['/ziele', 'risiko'], budget: ['/budget', 'position'], contact: ['/personen', 'kontakt'], shift: ['/einsaetze', 'einsatz'], folder: ['/dateien', 'ordner'], journal: ['/journal', 'eintrag'] };
  const [path, key] = routes[x.kind] ?? ['/journal', 'eintrag'];
  return `${base()}/p/${pid}${path}?${key}=${encodeURIComponent(x.id)}`;
}
export async function exportData(ctx: JournalCtx, opts: ExportOptions) {
  const items: JournalEntryDto[] = [];
  let after: string | undefined;
  do {
    const page = await list(ctx, opts.archived === '1', { ...opts, after });
    items.push(...page.items); after = page.next ?? undefined;
    if (items.length > 10000) throw unprocessable('Bitte den Exportzeitraum eingrenzen (höchstens 10.000 Einträge pro Export).');
  } while (after);
  if (opts.order !== 'desc') items.reverse();
  const [project] = await db.select({ name: schema.project.name }).from(schema.project).where(and(eq(schema.project.workspaceId, ctx.workspaceId), eq(schema.project.id, ctx.projectId)));
  const authors = new Set(items.flatMap(x => [x.authorId, ...[...x.body.matchAll(/<@([^>]+)>/g)].map(m => m[1]!)].filter((s): s is string => !!s)));
  const names = new Map(authors.size ? (await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).innerJoin(schema.projectMember, eq(schema.projectMember.userId, schema.user.id)).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.workspaceId, ctx.workspaceId), inArray(schema.user.id, [...authors])))).map(x => [x.id, x.name]) : []);
  const areaIds = [...new Set(items.flatMap(x => x.areaId ? [x.areaId] : []))];
  const areas = new Map(areaIds.length ? (await db.select({ id: schema.area.id, name: schema.area.name }).from(schema.area).where(and(eq(schema.area.workspaceId, ctx.workspaceId), eq(schema.area.projectId, ctx.projectId), inArray(schema.area.id, areaIds)))).map(x => [x.id, x.name]) : []);
  const plain = (x: JournalEntryDto) => x.body.replace(/<@([^>]+)>/g, (_, id: string) => names.get(id) ?? 'Ehemaliges Mitglied');
  const stamp = new Date().toISOString();
  const scope = [opts.from || opts.until ? `${opts.from || 'Beginn'} bis ${opts.until || 'ohne Enddatum'}` : 'Gesamter Zeitraum', opts.kind ? kindNames[opts.kind] : 'Alle Arten', opts.q ? `Suche: ${opts.q}` : '', opts.author ? `Verfasst von: ${names.get(opts.author) ?? 'ausgewählte Person'}` : '', opts.area && opts.area !== 'alle' ? `Bereich: ${opts.area === 'allgemein' ? 'Allgemein' : areas.get(opts.area) ?? 'ausgewählter Bereich'} (einschließlich Unterbereiche)` : 'Ganzes Projekt', opts.archived === '1' ? 'Archiv' : 'Aktive Einträge'].filter(Boolean).join(' · ');
  return { items, project: project?.name ?? 'Projekt', names, areas, plain, stamp, scope, pid: ctx.projectId };
}
type Data = Awaited<ReturnType<typeof exportData>>;
/** ADR 0216: Herkunft eines Eintrags im Export („Aus Aufgabe …“) */
const ORIGIN_LABEL: Record<string, string> = { task: 'Aus Aufgabe', comment: 'Aus Kommentar zu', page: 'Aus Notiz', topic: 'Aus Gespräch', file: 'Aus Datei', folder: 'Aus Ordner', event: 'Aus Termin', decision: 'Aus Entscheidung', approval: 'Aus Freigabe', intake: 'Aus Eingang', goal: 'Aus Ziel', risk: 'Aus Risiko', budget: 'Aus Budget', contact: 'Aus Kontakt', shift: 'Aus Einsatz' };
function originLine(x: JournalEntryDto) {
  const o = x.links?.find(l => l.relation === 'origin');
  if (!o) return '';
  return `<div class="by origin">${xml(ORIGIN_LABEL[o.kind] ?? 'Entstanden aus')} ${xml(o.kind === 'comment' ? `„${o.taskTitle ?? o.title}“` : o.title)}</div>`;
}
export function htmlProtocol(d: Data, opts: ExportOptions) {
  const compact = opts.detail === 'compact';
  const rich = (n: DescriptionNode, entry: JournalEntryDto): string => richHtml(n, {
    name: id => d.names.get(id) ?? 'Ehemaliges Mitglied',
    image: id => {
      const file = entry.attachments.find(a => a.id === id);
      return opts.images === '1' && file ? `<figure><img src="${xml(`${base()}/api/talk-attachments/${id}?inline=1`)}" alt="${xml(file.name)}" /><figcaption>${xml(file.name)}</figcaption></figure>` : '';
    },
    href: h => { try { return new URL(h, base()).href; } catch { return null; /* Ungültige Altadresse bleibt lesbarer Text. */ } },
  });
  const entries = d.items.map(x => `<article><div class="meta">${xml(day(x.occurredOn))} · ${xml(kindNames[x.kind])} · ${xml(x.areaId ? d.areas.get(x.areaId) : 'Allgemein')}</div><h2><a href="${xml(href(d.pid, { kind: 'journal', id: x.id }))}">${xml(x.title)}</a></h2><div class="by">${xml((x.aiPeriod ? 'KI-Assistent' : d.names.get(x.authorId ?? '') ?? 'Ehemaliges Mitglied'))} · Erfasst ${xml(when(x.createdAt))}${x.version > 1 ? ` · Fassung ${x.version}, geändert ${xml(when(x.updatedAt))}` : ''}</div>${originLine(x)}<div class="body">${compact ? `<p>${xml(d.plain(x).slice(0, 350))}${d.plain(x).length > 350 ? ' …' : ''}</p>` : x.bodyDoc ? rich(x.bodyDoc, x) : `<p class="plain">${xml(d.plain(x))}</p>`}</div>${x.links?.length ? `<ul class="links">${x.links.map(l => `<li><a href="${xml(href(d.pid, l))}">${xml(l.title)}</a>${l.kind === 'task' ? l.done ? ' · erledigt' : ' · offen' : ''}</li>`).join('')}</ul>` : ''}${!compact && x.attachments.length ? `<div class="attachments">Anhänge: ${x.attachments.map(a => `<a href="${xml(`${base()}/api/talk-attachments/${a.id}`)}">${xml(a.name)}</a>`).join(' · ')}</div>` : ''}</article>`).join('');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8" /><title>${xml(d.project)} – Projektprotokoll</title><style>
@page { size:A4; margin:18mm 16mm 20mm; @bottom-right { content: "Seite " counter(page) " / " counter(pages); font:9pt sans-serif; color:#71717a; } }
*{box-sizing:border-box}body{font:10pt/1.55 Arial,sans-serif;color:#27272a;max-width:185mm;margin:0 auto;padding:20px}header{border-bottom:3px solid #0f766e;padding-bottom:18px;margin-bottom:24px}h1{font-size:25pt;line-height:1.2;margin:6px 0 12px}.eyebrow{color:#0f766e;font-size:10pt;text-transform:uppercase;letter-spacing:.12em}.scope,.by,.meta,.attachments,figcaption{font-size:9pt;color:#62626d}.meta{font-weight:bold;color:#0f766e}article{padding:18px 0;border-bottom:1px solid #ddd}h2{font-size:15pt;line-height:1.3;margin:5px 0 7px;break-after:avoid}h3{font-size:12pt;break-after:avoid}p{margin:8px 0;orphans:3;widows:3}.plain{white-space:pre-wrap}.by{margin-bottom:12px}a{color:inherit;text-decoration:none;overflow-wrap:anywhere}.links{padding:10px 10px 10px 28px;background:#f4f4f5;border-radius:5px;break-inside:avoid}.links a{color:#0f766e}figure{margin:12px 0;break-inside:avoid}img{display:block;max-width:100%;max-height:160mm;object-fit:contain}blockquote{border-left:3px solid #ccc;padding-left:12px;margin-left:0}pre{background:#f4f4f5;border-radius:5px;padding:8px 10px;font:8.5pt/1.45 Consolas,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;break-inside:avoid}li,p,h2{overflow-wrap:anywhere}footer{margin-top:20px;color:#71717a;font-size:8pt}@media print{body{padding:0}*{print-color-adjust:exact}}
</style></head><body><header><div class="eyebrow">${compact ? 'Kompaktbericht' : 'Fortlaufendes Projektprotokoll'}</div><h1>${xml(d.project)}</h1><div class="scope">${xml(d.scope)}</div><div class="scope">${d.items.length} Einträge · ${opts.order === 'desc' ? 'Neueste' : 'Älteste'} zuerst · Exportstand ${xml(when(d.stamp))} (${xml(config.timeZone)})</div></header>${entries || '<p>Keine Einträge für diese Auswahl.</p>'}<footer>Werft · ${xml(d.project)} · Export der zum Erstellungszeitpunkt sichtbaren Inhalte. Verknüpfte Aufgaben zeigen ihren aktuellen Stand.</footer></body></html>`;
}
const headings = ['Datum','Art','Bereich','Titel','Text','Verfasst von','Erfasst am','Geändert am','Fassung','Journal-Link','Verknüpfte Inhalte','Quellen-Links','Anhänge'];
function rows(d: Data) { return d.items.map(x => [x.occurredOn, kindNames[x.kind]!, x.areaId ? d.areas.get(x.areaId) ?? '' : 'Allgemein', x.title, d.plain(x), (x.aiPeriod ? 'KI-Assistent' : d.names.get(x.authorId ?? '') ?? 'Ehemaliges Mitglied'), x.createdAt, x.updatedAt, String(x.version), href(d.pid, { kind: 'journal', id: x.id }), (x.links ?? []).map(l => `${l.title}${l.kind === 'task' ? l.done ? ' (erledigt)' : ' (offen)' : ''}`).join('\n'), (x.links ?? []).map(l => href(d.pid, l)).join('\n'), x.attachments.map(a => a.name).join('\n')]); }
export function csvProtocol(d: Data) {
  const cell = (v: string) => `"${(/^[\s]*[=+@-]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;
  return '\ufeff' + [headings, ...rows(d)].map(r => r.map(cell).join(';')).join('\r\n');
}
/** Inline-Strings statt Formeln; echte .xlsx mit Filter, Kopfzeile, Textumbruch und klickbaren Journal-Links. */
export function xlsxProtocol(d: Data) {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const data = [headings, ...rows(d)];
  const sheetRows = (rows: string[][]) => rows.map((r,i) => `<row r="${i+1}">${r.map((v,j) => `<c r="${String.fromCharCode(65+j)}${i+1}" t="inlineStr" s="${i === 0 ? 1 : 0}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`).join('');
  const rels = d.items.map((x,i) => `<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(href(d.pid,{kind:'journal',id:x.id}))}" TargetMode="External"/>`).join('');
  const files: Record<string,string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${[1,2].map(i => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Protokoll" sheetId="1" r:id="rId1"/><sheet name="Exportstand" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': `<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${[14,18,22,38,75,24,25,25,10,45,45,45,35].map((w,i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows(data)}</sheetData><autoFilter ref="A1:M${data.length}"/>${d.items.length ? `<hyperlinks>${d.items.map((_,i) => `<hyperlink ref="J${i+2}" r:id="rId${i+1}"/>`).join('')}</hyperlinks>` : ''}</worksheet>`,
    'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    'xl/worksheets/sheet2.xml': `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="2" width="100" customWidth="1"/></cols><sheetData>${sheetRows([['Angabe','Wert'],['Projekt',d.project],['Exportstand',d.stamp],['Auswahl',d.scope],['Einträge',String(d.items.length)]])}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k,v]) => [k,strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+v)])));
}
