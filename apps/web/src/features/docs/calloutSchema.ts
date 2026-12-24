/** Keep the same in browser and server. Fixed types instead of freely importable CSS values. */
import { Node } from '@tiptap/core';

export const CALLOUTS = {
  info: { label: 'Info', icon: 'ℹ', color: '#1d4ed8', background: '#eff6ff' },
  tip: { label: 'Tipp', icon: '✦', color: '#0f766e', background: '#f0fdfa' },
  question: { label: 'Frage', icon: '?', color: '#7e22ce', background: '#faf5ff' },
  warning: { label: 'Warnung', icon: '⚠', color: '#92400e', background: '#fffbeb' },
  danger: { label: 'Problem', icon: '!', color: '#b91c1c', background: '#fef2f2' },
  success: { label: 'Erfolg', icon: '✓', color: '#166534', background: '#f0fdf4' },
  decision: { label: 'Entscheidung', icon: '◆', color: '#334155', background: '#f1f5f9' },
} as const;
export type CalloutKind = keyof typeof CALLOUTS;
export const calloutKind = (value: unknown): CalloutKind => typeof value === 'string' && Object.hasOwn(CALLOUTS, value) ? value as CalloutKind : 'info';

export const CalloutNode = Node.create({
  name: 'werftCallout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return { kind: { default: 'info', parseHTML: (el) => calloutKind(el.getAttribute('data-kind')), rendered: false } };
  },
  parseHTML() {
    return [{ tag: 'div[data-werft-callout]', contentElement: (el) => el.querySelector('.doc-callout-content') ?? el }];
  },
  renderHTML({ node }) {
    const kind = calloutKind(node.attrs.kind);
    const type = CALLOUTS[kind];
    return ['div', { 'data-werft-callout': '', 'data-kind': kind,
      style: `border-left:3px solid ${type.color};border-radius:8px;padding:12px 16px;margin:16px 0;background:var(--doc-callout-bg,${type.background});color:var(--doc-callout-text,#18181b)` },
      ['div', { class: 'doc-callout-label', contenteditable: 'false', style: `font-weight:600;margin-bottom:6px;color:var(--doc-callout-accent,${type.color})` },
        ['span', { 'aria-hidden': 'true' }, `${type.icon} `], type.label],
      ['div', { class: 'doc-callout-content' }, 0],
    ];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parent.type.name !== 'paragraph' || $from.parent.content.size) return false;
        const depth = $from.depth - 1;
        if (depth < 1 || $from.node(depth).type.name !== this.name || $from.index(depth) !== $from.node(depth).childCount - 1) return false;
        return this.editor.commands.lift(this.name);
      },
      'Mod-Enter': () => {
        const { $from } = this.editor.state.selection;
        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name !== this.name) continue;
          const pos = $from.after(depth);
          return this.editor.chain().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).run();
        }
        return false;
      },
    };
  },
});
