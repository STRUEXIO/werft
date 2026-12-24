/** In Browser und Server identisch halten. Dunkle Töne bleiben auch auf Textmarkern lesbar. */
import { Mark } from '@tiptap/core';
export const TEXT_COLORS = { blue: '#1e40af', green: '#166534', red: '#991b1b', purple: '#6b21a8', orange: '#9a3412', gray: '#52525b' } as const;
export type TextColor = keyof typeof TEXT_COLORS;
export const textColor = (value: unknown): TextColor | null => typeof value === 'string' && Object.hasOwn(TEXT_COLORS, value) ? value as TextColor : null;
export const TextColorMark = Mark.create({
  name: 'textColor',
  addAttributes() {
    return { color: { default: 'blue', parseHTML: (el) => textColor(el.getAttribute('data-text-color')) ?? 'blue', rendered: false } };
  },
  parseHTML: () => [{ tag: 'span[data-text-color]', getAttrs: (el) => textColor(el.getAttribute('data-text-color')) ? null : false }],
  renderHTML({ mark }) {
    const color = textColor(mark.attrs.color);
    return color ? ['span', { 'data-text-color': color, style: `--doc-text-ink:${TEXT_COLORS[color]};color:var(--doc-text-color,${TEXT_COLORS[color]})` }, 0] : ['span', {}, 0];
  },
});
