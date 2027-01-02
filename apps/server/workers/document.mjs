// Run outside the application heap. Only read local XML parts. Never execute macros or resolve network targets.
import { inflateRawSync } from 'node:zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const limit = 2 * 1024 * 1024;
function archive(buf) {
  const entries = new Map();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > buf.length) return;
  let p = buf.readUInt32LE(end + 16);
  const count = buf.readUInt16LE(end + 10);
  if (count > 4096) return;
  for (let i = 0; i < count && p + 46 <= end; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return;
    const length = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + length);
    if (entries.has(name)) return;
    entries.set(name, p);
    p += 46 + length + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  let remaining = 12 * 1024 * 1024;
  return (name, optional = false) => {
    const pos = entries.get(name);
    if (pos === undefined && optional) return;
    if (pos === undefined) process.exit(2);
    const offset = buf.readUInt32LE(pos + 42);
    const method = buf.readUInt16LE(pos + 10);
    if (buf.readUInt16LE(pos + 8) & 1 || ![0, 8].includes(method) || buf.readUInt32LE(offset) !== 0x04034b50) process.exit(2);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const size = buf.readUInt32LE(pos + 20);
    const length = buf.readUInt32LE(pos + 24);
    if (start + size > buf.readUInt32LE(end + 16)) process.exit(2);
    remaining -= length;
    if (length > limit || remaining < 0) process.exit(3);
    const raw = buf.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(raw, { maxOutputLength: limit }) : raw;
    if (data.length !== length) process.exit(2);
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) process.exit(2);
    return xml;
  };
}

function presentation() {
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
  const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
  const deck = parser.parse(read('ppt/presentation.xml'))['p:presentation'];
  const rels = parser.parse(read('ppt/_rels/presentation.xml.rels')).Relationships;
  const paths = new Map(list(rels.Relationship).filter(r => r['@_TargetMode'] !== 'External')
    .map(r => [r['@_Id'], r['@_Target']]));
  const ordered = new XMLParser({ preserveOrder: true, ignoreAttributes: false, htmlEntities: true,
    parseTagValue: false, trimValues: false });
  function collect(nodes, parts) {
    for (const node of nodes) {
      if (node['a:t']) {
        for (const run of node['a:t']) if (typeof run['#text'] === 'string') parts.push(run['#text']);
      } else if (node['a:br']) parts.push(' ');
      else {
        for (const [key, children] of Object.entries(node)) {
          if (!Array.isArray(children) || key.endsWith(':extLst') || key === 'mc:Fallback') continue;
          collect(children, parts);
          if (key === 'a:p') parts.push(' ');
        }
      }
    }
  }
  // Keep empty slots so hidden or image-only slides do not shift later hits.
  const slides = list(deck['p:sldIdLst']?.['p:sldId']);
  for (const [index, slide] of slides.entries()) {
    if (index) process.stdout.write('\f');
    const target = paths.get(slide['@_r:id']);
    if (!/^(?:[/]ppt[/])?slides[/][^/]+[.]xml$/.test(target)) process.exit(2);
    const root = ordered.parse(read(target.startsWith('/') ? target.slice(1) : 'ppt/' + target))
      .find(node => node['p:sld']);
    if (!root) process.exit(2);
    if (['0', 'false'].includes(root[':@']?.['@_show'])) continue;
    const tree = root['p:sld'].find(node => node['p:cSld'])?.['p:cSld'].find(node => node['p:spTree']);
    const parts = [];
    if (tree) collect(tree['p:spTree'], parts);
    process.stdout.write(parts.join('').replace(/\s+/g, ' '));
  }
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const read = archive(Buffer.concat(chunks));
if (!read) process.exit(2);
if (process.argv[2] === 'pptx') presentation();
else if (process.argv[2] === 'xlsx') {
  const parser = new XMLParser({ htmlEntities: true, ignoreAttributes: false, parseTagValue: false, trimValues: false, removeNSPrefix: true });
  const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
  const text = value => typeof value === 'string' ? value : value?.['#text'] ?? '';
  const rich = item => text(item?.t) + list(item?.r).map(run => text(run.t)).join('');
  const book = parser.parse(read('xl/workbook.xml')).workbook;
  const rels = parser.parse(read('xl/_rels/workbook.xml.rels')).Relationships;
  const paths = new Map(list(rels.Relationship).filter(r => r['@_TargetMode'] !== 'External')
    .map(r => [r['@_Id'], r['@_Target']]));
  const shared = read('xl/sharedStrings.xml', true);
  const strings = shared ? list(parser.parse(shared).sst.si).map(rich) : [];
  const sheets = [];
  let budget = 512 * 1024;
  for (const sheet of list(book.sheets.sheet)) {
    if ((sheet['@_state'] ?? 'visible') !== 'visible') continue;
    const target = paths.get(sheet['@_id']);
    if (!/^(?:[/]xl[/])?worksheets[/][^/]+[.]xml$/.test(target)) continue;
    const data = parser.parse(read(target.startsWith('/') ? target.slice(1) : 'xl/' + target)).worksheet.sheetData;
    const cells = [];
    for (const row of list(data?.row)) {
      if (['1', 'true'].includes(row['@_hidden'])) continue;
      for (const cell of list(row.c)) {
        const type = cell['@_t'];
        const value = text(cell.v);
        const content = type === 'inlineStr' ? rich(cell.is)
          : type === 's' ? (/^[0-9]+$/.test(value) ? strings[Number(value)] : '')
          : value;
        if (!content) continue;
        budget -= content.length + 1;
        if (budget < 0) process.exit(3);
        cells.push(content);
      }
    }
    if (cells.length) sheets.push([sheet['@_name'], cells.join(' ')]);
  }
  process.stdout.write(JSON.stringify(sheets));
} else {
  visit(new XMLParser({ preserveOrder: true, parseTagValue: false, trimValues: false }).parse(read('word/document.xml')));
}
function visit(nodes) {
  for (const node of nodes) {
    for (const [key, children] of Object.entries(node)) {
      if (key === 'w:t') {
        for (const part of children) if (typeof part['#text'] === 'string') process.stdout.write(part['#text']);
      } else if (key === 'w:tab' || key === 'w:br') process.stdout.write(' ');
      else if (key !== 'w:del' && key !== 'w:moveFrom' && Array.isArray(children)) {
        visit(children);
        if (key === 'w:p') process.stdout.write('\n');
      }
    }
  }
}
