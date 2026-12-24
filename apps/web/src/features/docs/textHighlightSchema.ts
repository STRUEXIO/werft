/** In Browser und Server identisch halten: eine kleine, kontrastreiche Textmarker-Palette. */
import { Mark } from '@tiptap/core';

export const TEXT_HIGHLIGHTS = { yellow: '#fef08a', green: '#bbf7d0', blue: '#bfdbfe', pink: '#fbcfe8', orange: '#fed7aa', purple: '#e9d5ff' } as const;
export type TextHighlightColor = keyof typeof TEXT_HIGHLIGHTS;
export const textHighlightColor = (value: unknown): TextHighlightColor => typeof value === 'string' && Object.hasOwn(TEXT_HIGHLIGHTS, value) ? value as TextHighlightColor : 'yellow';
export const TextHighlightMark = Mark.create({
  name: 'textHighlight',
  priority: 110,
  addAttributes() {
    return { color: { default: 'yellow', parseHTML: (el) => textHighlightColor(el.getAttribute('data-highlight-color')), rendered: false } };
  },
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML({ mark }) {
    const color = textHighlightColor(mark.attrs.color);
    return ['mark', { 'data-highlight-color': color, style: `background-color:${TEXT_HIGHLIGHTS[color]};color:#18181b;border-radius:2px` }, 0];
  },
  addKeyboardShortcuts() {
    return { 'Mod-Shift-h': () => this.editor.commands.toggleMark(this.name, { color: 'yellow' }) };
  },
});
