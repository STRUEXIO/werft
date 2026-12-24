import { describe, expect, it } from 'vitest';
import { normalizeDescriptionLinks, copyDescription, descriptionFromText, descriptionText, serializeDescription, validDescription } from './taskDescription.js';
describe('Aufgaben-Dokument', () => {
  it('bewahrt alten Klartext, Zeilenumbrüche und HTML-Zeichen ohne Interpretation', () => {
    const text = '<b>alt</b>\n\nZweite Zeile';
    const doc = descriptionFromText(text);
    expect(validDescription(doc)).toBe(true); expect(descriptionText(doc)).toBe(text);
  });
  it('begrenzt Tiefe, Umfang und unerlaubte Attribute', () => {
    let node = descriptionFromText('x');
    for (let i = 0; i < 30; i++) node = { type: 'blockquote', content: [node] };
    expect(validDescription({ type: 'doc', content: [node] })).toBe(false);
    expect(validDescription(descriptionFromText('x'.repeat(100001)))).toBe(false);
    expect(validDescription({ type: 'doc', content: [{ type: 'paragraph', attrs: { onclick: 'bad()' } }] })).toBe(false);
  });
  it('akzeptiert die vollständigen Editor-Linkattribute und vergleicht unabhängig von jsonb-Schlüsselreihenfolge', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Website', marks: [{ type: 'link', attrs: { href: 'https://example.org', target: '_blank', rel: 'noopener noreferrer nofollow', title: null, class: null } }] }] }] };
    expect(validDescription(doc)).toBe(true);
    expect(serializeDescription(doc)).toBe(serializeDescription({ content: doc.content, type: 'doc' }));
  });
  it('bereinigt Linkattribute aus E-Mails ohne Text, Formatierung und sichere Adresse zu verlieren', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Projektwebsite', marks: [{ type:'bold' }, { type:'link', attrs:{href:'https://example.org/info',class:'OWAAutoLink',target:'_self',rel:'noreferrer',title:'Website'} }] }] }] };
    expect(validDescription(doc)).toBe(false);
    const clean = normalizeDescriptionLinks(doc);
    expect(validDescription(clean)).toBe(true); expect(descriptionText(clean)).toBe('Projektwebsite');
    expect(clean.content![0]!.content![0]!.marks).toEqual([{type:'bold'},{type:'link',attrs:{href:'https://example.org/info',class:null,target:'_blank',rel:'noopener noreferrer nofollow',title:'Website'}}]);
    expect(serializeDescription(doc)).toBe(serializeDescription(clean));
    expect(doc.content[0]!.content[0]!.marks[1]!.attrs!.class).toBe('OWAAutoLink');
  });
  it('übernimmt keine fremden Linkprotokolle und begrenzt Mail-Titel', () => {
    const link=(href:string) => ({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Bleibt lesbar',marks:[{type:'link',attrs:{href,title:'x'.repeat(1000)}}]}]}]});
    for (const href of ['javascript:alert(1)','data:text/html,x','file:///privat','https://example.org/' + String.fromCharCode(10) + 'bad']) {
      const clean=normalizeDescriptionLinks(link(href)); expect(validDescription(clean)).toBe(true); expect(descriptionText(clean)).toBe('Bleibt lesbar');
      expect(clean.content![0]!.content![0]!.marks).toEqual([]);
    }
    for (const href of ['mailto:info@example.org','/a/PRJ-12','https://example.org']) {
      const clean=normalizeDescriptionLinks(link(href)); expect(validDescription(clean)).toBe(true); expect(clean.content![0]!.content![0]!.marks![0]!.attrs!.title!.length).toBe(500);
    }
  });
  it('erlaubt Codeblöcke mit reinem Text, ohne Markierungen und mit kurzer Sprachangabe', () => {
    const code = (block: Record<string, unknown>) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Log:' }] }, { type: 'codeBlock', ...block }] });
    const ok = code({ attrs: { language: null }, content: [{ type: 'text', text: 'docker compose logs -f\n# #include @user' }] });
    expect(validDescription(ok)).toBe(true);
    expect(descriptionText(ok)).toBe('Log:\ndocker compose logs -f\n# #include @user');
    expect(validDescription(code({}))).toBe(true);
    expect(validDescription(code({ attrs: { language: 'bash' }, content: [{ type: 'text', text: 'ls' }] }))).toBe(true);
    expect(validDescription(code({ attrs: { language: '<script>' }, content: [{ type: 'text', text: 'ls' }] }))).toBe(false);
    expect(validDescription(code({ attrs: { class: 'x' }, content: [{ type: 'text', text: 'ls' }] }))).toBe(false);
    expect(validDescription(code({ content: [{ type: 'text', text: 'ls', marks: [{ type: 'bold' }] }] }))).toBe(false);
    expect(validDescription(code({ content: [{ type: 'paragraph' }] }))).toBe(false);
    expect(validDescription(code({ content: [{ type: 'mention', attrs: { id: 'u1' } }] }))).toBe(false);
  });
  it('kopiert Formatierung ohne geschützte Bild- oder Personenbezüge', () => {
    const doc = { type: 'doc', content: [{ type: 'image', attrs: { src: '/api/attachments/00000000-0000-4000-8000-000000000000?inline=1' } }, { type: 'paragraph', content: [{ type: 'text', text: 'Inhalt', marks: [{ type: 'bold' }] }, { type: 'mention', attrs: { id: 'person' } }] }] };
    const copy = copyDescription(doc)!;
    expect(validDescription(copy)).toBe(true); expect(descriptionText(copy)).toBe('Inhalt'); expect(JSON.stringify(copy)).not.toContain('attachments');
  });
});
