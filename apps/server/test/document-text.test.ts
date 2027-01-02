import { expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { documentLimit, documentText } from '../src/modules/files/documentText.js';

it('rejects invalid signatures, oversized input and unreadable documents', async () => {
  expect((await documentText(Buffer.alloc(0), 'pdf')).status).toBe('failed');
  expect((await documentText(Buffer.alloc(0), 'docx')).status).toBe('failed');
  expect((await documentText(Buffer.alloc(documentLimit + 1), 'docx')).status).toBe('limit');
  expect((await documentText(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'docx')).body).toBeNull();
});

it('limits Word XML and ignores deleted text, relationships, macros and field instructions', async () => {
  const read = (xml: string) => documentText(Buffer.from(zipSync({
    'word/document.xml': strToU8(xml), 'word/vbaProject.bin': strToU8('MacroMarker'),
    'word/_rels/document.xml.rels': strToU8('ExternalMarker'),
  })), 'docx');
  expect((await read('<w:document><w:p><w:del><w:t>Removed</w:t></w:del><w:instrText>Hidden</w:instrText><w:t>Current</w:t></w:p></w:document>')).body).toBe('Current');
  expect((await read('<!DOCTYPE sample><w:document/>')).body).toBeNull();
  expect((await read('X'.repeat(2100000))).body).toBeNull();
});

it('reads visible workbook cells in workbook order without evaluating instructions', async () => {
  const bytes = zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Costs" r:id="b"/><sheet name="Payroll" state="veryHidden" r:id="a"/><sheet name="Shift" r:id="c"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="a" Target="worksheets/hidden.xml"/><Relationship Id="c" Target="/xl/worksheets/other.xml"/><Relationship Id="b" Target="worksheets/main.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><r><t>Sub</t></r><r><t>total</t></r></si><si><t>Unused</t></si></sst>'),
    'xl/worksheets/main.xml': strToU8('<worksheet><sheetData><row><c t="s"><v>0</v></c><c><f>SUM(A1:A5)</f><v>42</v></c></row><row hidden="1"><c><v>123</v></c></row></sheetData></worksheet>'),
    'xl/worksheets/other.xml': strToU8('<worksheet><sheetData><row><c t="inlineStr"><is><t>Caf&#233;</t></is></c></row></sheetData></worksheet>'),
    'xl/worksheets/hidden.xml': strToU8('<worksheet><sheetData><row><c><v>999</v></c></row></sheetData></worksheet>'),
    'xl/vbaProject.bin': strToU8('MacroMarker'),
  });
  expect(await documentText(Buffer.from(bytes), 'xlsx')).toEqual({
    status: 'ready', body: 'Subtotal 42\fCafé', sheetNames: ['Costs', 'Shift'],
  });
});

it('orders slides by relationship, retains hidden positions and excludes notes and external targets', async () => {
  const { slideFixture } = await import('./slideFixture.js');
  expect(await documentText(slideFixture(), 'pptx')).toEqual({ status: 'ready', body: 'OrchidMarker\f\fTulipMarker' });
  expect(await documentText(slideFixture('External'), 'pptx')).toEqual({ status: 'failed', body: null });
});
