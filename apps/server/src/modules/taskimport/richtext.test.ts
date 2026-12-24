import { describe, expect, it } from 'vitest';
import { validDescription } from '@werft/domain';
import { htmlToDescription } from './richtext.js';

describe('HTML aus KaBa → Aufgabenbeschreibung', () => {
  it('übernimmt Absätze, Überschriften, Listen, Aufgabenlisten und Auszeichnungen', () => {
    const doc = htmlToDescription(
      '<h1>Plan</h1><p>Bitte <strong>bis Freitag</strong> <em>klären</em> – <a href="https://example.org" target="_self" class="x">Link</a>.</p>' +
        '<ul><li><p>eins</p></li><li><p>zwei</p></li></ul><ol start="3"><li><p>drei</p></li></ol>' +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>erledigt</p></li></ul>' +
        '<blockquote><p>Zitat</p></blockquote><hr><pre><code>npm i\nnpm t</code></pre><h4>Klein</h4>',
    )!;
    expect(validDescription(doc)).toBe(true);
    const types = doc.content!.map((n) => n.type);
    expect(types).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'horizontalRule', 'codeBlock', 'heading']);
    expect(doc.content![7]!.content).toEqual([{ type: 'text', text: 'npm i\nnpm t' }]);
    expect(doc.content![0]!.attrs).toEqual({ level: 2 });
    expect(doc.content!.at(-1)!.attrs).toEqual({ level: 3 });
    const link = doc.content![1]!.content!.find((n) => n.marks?.some((m) => m.type === 'link'))!;
    expect(link.marks![0]!.attrs!.href).toBe('https://example.org');
    expect(link.marks![0]!.attrs!.class).toBeNull();
    expect(doc.content![4]!.content![0]!.attrs).toEqual({ checked: true });
  });

  it('entfernt Skripte und gefährliche Links, Bilder und Tabellen behalten ihren Text', () => {
    const doc = htmlToDescription('<p>a<script>alert(1)</script></p><p><a href="javascript:alert(1)">klick</a></p><img src="x.png" alt="Foto"><table><tr><td>A</td><td>B</td></tr></table>')!;
    expect(validDescription(doc)).toBe(true);
    const json = JSON.stringify(doc);
    expect(json).not.toContain('alert');
    expect(json).not.toContain('javascript');
    expect(json).toContain('klick');
    expect(json).toContain('A');
  });

  it('leer bleibt leer', () => {
    expect(htmlToDescription('')).toBeNull();
    expect(htmlToDescription('<p></p>')).toBeNull();
    expect(htmlToDescription(null)).toBeNull();
  });
});
