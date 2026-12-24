import '../../i18n/deLazy.js';
import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../platform/clipboard.js';
import { toast } from '../../platform/toast.js';
import type { ProjectMemberDto } from '@werft/contracts';
import { descriptionImageId, descriptionLink, type DescriptionNode } from '@werft/domain';
import { t } from '../../i18n/index.js';

/** Sichere, leichte Kommentaransicht: React escaped Text; kein HTML-Parser und kein Editor je Kommentar. */
export function FormattedText({ doc, members, onImage }: { doc: DescriptionNode; members: ProjectMemberDto[]; onImage?: (id: string) => void }) {
  const node = (n: DescriptionNode, index: number): ReactNode => {
    const children = n.content?.map(node);
    switch (n.type) {
      case 'doc': return <div key={index} className="description-prose">{children}</div>;
      case 'text': {
        let text: ReactNode = n.text;
        for (const mark of n.marks ?? []) {
          if (mark.type === 'bold') text = <strong>{text}</strong>;
          if (mark.type === 'italic') text = <em>{text}</em>;
          if (mark.type === 'strike') text = <s>{text}</s>;
          if (mark.type === 'code') text = n.marks!.some(m => m.type === 'link') ? <code>{text}</code> : <code title={t('code.copy')} className="cursor-copy" onClick={e => { if (!window.getSelection()?.isCollapsed) return; e.preventDefault(); void copyWithToast(n.text ?? ''); }}>{text}</code>;
          if (mark.type === 'link' && descriptionLink(mark.attrs?.href)) text = <a href={mark.attrs!.href!} target={mark.attrs!.href!.startsWith('/a/') ? undefined : '_blank'} rel="noopener noreferrer nofollow">{text}</a>;
        }
        return <span key={index}>{text}</span>;
      }
      case 'paragraph': return <p key={index}>{children?.length ? children : <br />}</p>;
      case 'heading': return n.attrs?.level === 3 ? <h3 key={index}>{children}</h3> : <h2 key={index}>{children}</h2>;
      case 'bulletList': return <ul key={index}>{children}</ul>;
      case 'orderedList': return <ol key={index} start={Number(n.attrs?.start ?? 1)}>{children}</ol>;
      case 'listItem': return <li key={index}>{children}</li>;
      case 'taskList': return <ul key={index} data-type="taskList">{children}</ul>;
      case 'taskItem': return <li key={index} data-type="taskItem"><input type="checkbox" checked={!!n.attrs?.checked} disabled aria-label={t('desc.check')} /><div>{children}</div></li>;
      case 'blockquote': return <blockquote key={index}>{children}</blockquote>;
      case 'hardBreak': return <br key={index} />;
      case 'horizontalRule': return <hr key={index} />;
      case 'codeBlock': { const code = (n.content ?? []).map(c => c.text ?? '').join(''); return <pre key={index} className="has-code-copy" spellCheck={false}><CopyCode text={code} /><code>{code}</code></pre>; }
      case 'mention': return <span key={index} className="rounded bg-orange-100 px-1 text-orange-900 dark:bg-orange-950 dark:text-orange-200">@{members.find(m => m.userId === n.attrs?.id)?.name ?? t('desc.member')}</span>;
      case 'image': { const id = descriptionImageId(n.attrs?.src); if (!id) return null; const img = <img src={imagePreviewUrl(String(n.attrs!.src), 1280)} alt={String(n.attrs?.alt ?? '')} loading="lazy" />; return onImage ? <button type="button" key={index} onClick={() => onImage(id)} className="max-w-full cursor-zoom-in" aria-label={String(n.attrs?.alt || t('desc.image'))}>{img}</button> : <span key={index}>{img}</span>; }
      default: return null;
    }
  };
  return node(doc, 0);
}

async function copyWithToast(text: string) {
  const ok = await copyText(text);
  toast(t(ok ? 'code.copied' : 'code.copyFailed'), { kind: ok ? 'success' : 'error' });
}

/** ADR 0251: Kopierknopf am Codeblock – nicht Teil des Dokuments; Kopieren nur über copyText (iOS-Ersatzweg) */
export function CopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="code-copy" data-copied={copied ? '' : undefined} aria-label={t('code.copyBlock')} title={t('code.copyBlock')} onClick={async () => {
    if (!await copyText(text)) return void toast(t('code.copyFailed'), { kind: 'error' });
    setCopied(true); window.setTimeout(() => setCopied(false), 1500);
  }}><span>{copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}</span><span data-label>{t(copied ? 'code.copied' : 'code.copy')}</span></button>;
}
