import { describe, expect, it } from 'vitest';
import { markdownToJson } from '../src/modules/docs/markdown.js';
import { jsonToHtml, jsonToState, jsonToText } from '../src/modules/docs/richtext.js';

const P = (...c: object[]) => ({ type: 'paragraph', content: c });
const T = (text: string, marks?: object[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

describe('Markdown → Notiz (0.371.6)', () => {
  it('schlichter Text bleibt wie bisher: Absätze, Zeilenumbrüche, „- “-Listen', () => {
    expect(markdownToJson('Bitte mitbringen:\n\n- Kabel\n- Stecker')).toEqual({ type: 'doc', content: [
      P(T('Bitte mitbringen:')),
      { type: 'bulletList', content: [{ type: 'listItem', content: [P(T('Kabel'))] }, { type: 'listItem', content: [P(T('Stecker'))] }] },
    ] });
    expect(markdownToJson('Zeile 1\nZeile 2')).toEqual({ type: 'doc', content: [P(T('Zeile 1'), { type: 'hardBreak' }, T('Zeile 2'))] });
  });

  it('Assistenten-Antwort: Überschriften, Fett, nummerierte Liste, Tabelle, Link, Code – gültig im Schema', () => {
    const md = [
      '## Offene Punkte booking.MINT',
      '',
      'Die **Sicherheit** hat Vorrang [1].',
      '',
      '1. Verifizierungslink patchen (`K1`)',
      '2. Export prüfen',
      '',
      '| Bereich | Punkt |',
      '| --- | --- |',
      '| Barrierefreiheit | Kontraste *prüfen* |',
      '| Recht | Impressum |',
      '',
      '- [x] DEBUG aus',
      '- [ ] Logs ansehen',
      '',
      'Mehr: [Audit](https://example.org/a) und [böse](javascript:alert(1)) <script>x</script>',
    ].join('\n');
    const json = markdownToJson(md);
    const c = json.content!;
    expect(c[0]).toEqual({ type: 'heading', attrs: { level: 2 }, content: [T('Offene Punkte booking.MINT')] });
    expect(c[1]).toEqual(P(T('Die '), T('Sicherheit', [{ type: 'bold' }]), T(' hat Vorrang [1].')));
    expect(c[2]).toMatchObject({ type: 'orderedList', attrs: { start: 1 } });
    expect(JSON.stringify(c[2])).toContain('{"type":"text","text":"K1","marks":[{"type":"code"}]}');
    expect(c[3]).toMatchObject({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader' }, { type: 'tableHeader' }] }, {}, {}] });
    expect(JSON.stringify(c[3])).toContain('{"type":"text","text":"prüfen","marks":[{"type":"italic"}]}');
    expect(c[4]).toMatchObject({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true } }, { type: 'taskItem', attrs: { checked: false } }] });
    const last = JSON.stringify(c[5]);
    expect(last).toContain('"href":"https://example.org/a"');
    expect(last).not.toContain('javascript:');
    // the editor schema accepts it, HTML has no script
    expect(() => jsonToState(json)).not.toThrow();
    expect(jsonToHtml(json)).not.toContain('<script');
    expect(jsonToText(json)).toContain('Verifizierungslink patchen');
  });
});
