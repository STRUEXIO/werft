import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { copyText } from '../../platform/clipboard.js';
import { toast } from '../../platform/toast.js';

/** ADR 0251: Kopierknopf für Code – ohne Editor-Abhängigkeit (auch für gerenderte Notizen auf Freigabelinks) */
const ICON_COPY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_DONE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

export async function copyWithFeedback(text: string, button?: HTMLElement | null) {
  const ok = await copyText(text);
  if (!ok) return void toast(t('code.copyFailed'), { kind: 'error' });
  if (button) {
    const label = button.querySelector('[data-label]');
    button.dataset.copied = '';
    button.querySelector('[data-icon]')!.innerHTML = ICON_DONE;
    if (label) label.textContent = t('code.copied');
    window.setTimeout(() => {
      delete button.dataset.copied;
      button.querySelector('[data-icon]')!.innerHTML = ICON_COPY;
      if (label) label.textContent = t('code.copy');
    }, 1500);
  } else toast(t('code.copied'), { kind: 'success' });
}

export function copyButton(kind: 'block' | 'inline', text: () => string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = kind === 'block' ? 'code-copy' : 'code-copy-inline';
  button.contentEditable = 'false';
  button.setAttribute('aria-label', t(kind === 'block' ? 'code.copyBlock' : 'code.copy'));
  button.title = t(kind === 'block' ? 'code.copyBlock' : 'code.copy');
  button.innerHTML = `<span data-icon>${ICON_COPY}</span>${kind === 'block' ? `<span data-label>${t('code.copy')}</span>` : ''}`;
  // nicht den Fokus aus dem Editor ziehen und keine Auswahl im Dokument auslösen
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void copyWithFeedback(text(), button);
  });
  return button;
}

/** Für gerenderte Notizen außerhalb des Editors (Freigabelinks): Knöpfe an alle `pre` setzen */
export function enhanceCodeBlocks(root: HTMLElement) {
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.querySelector(':scope > .code-copy')) continue;
    pre.classList.add('has-code-copy');
    pre.prepend(copyButton('block', () => pre.querySelector('code')?.textContent ?? pre.textContent ?? ''));
  }
}
