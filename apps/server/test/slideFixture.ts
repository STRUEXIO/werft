import { strToU8, zipSync } from 'fflate';

export function slideFixture(mode = 'Internal') {
  const slide = (title: string, attrs = '') => strToU8(`<p:sld ${attrs}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r><a:r><a:t>Marker</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  return Buffer.from(zipSync({
    'ppt/presentation.xml': strToU8('<p:presentation><p:sldIdLst><p:sldId r:id="b"/><p:sldId r:id="a"/><p:sldId r:id="c"/></p:sldIdLst></p:presentation>'),
    'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="/ppt/slides/slide2.xml"/><Relationship Id="c" TargetMode="${mode}" Target="slides/slide3.xml"/></Relationships>`),
    'ppt/slides/slide1.xml': slide('Private', 'show="0"'),
    'ppt/slides/slide2.xml': slide('Orchid'),
    'ppt/slides/slide3.xml': slide('Tulip'),
    'ppt/notesSlides/notesSlide3.xml': slide('Notes'),
  }));
}
