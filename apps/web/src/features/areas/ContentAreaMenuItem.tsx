import { Layers, MoreHorizontal } from 'lucide-react';
import { useRights } from '../../platform/rights.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { t } from '../../i18n/index.js';
import { useTaskAreaDropEnabled } from './TaskAreaDrop.js';
import type { AreaContent } from './ContentAreaDrag.js';
import { openContentAreaMove } from './contentAreaMove.js';
export function ContentAreaMenuItem({ content }: { content: AreaContent }) {
  const rights = useRights(), enabled = useTaskAreaDropEnabled();
  return enabled && rights.edit && !rights.guest && content.item.version > 0 ? <MenuItem onSelect={() => setTimeout(() => openContentAreaMove(content), 0)} data-menu-action="area-move"><Layers className="size-4" aria-hidden />{t('areas.assign')}</MenuItem> : null;
}
export function ContentMoveMenu({ content }: { content: AreaContent }) {
  const rights = useRights(), enabled = useTaskAreaDropEnabled();
  return enabled && rights.edit && !rights.guest && content.item.version > 0 ? <span className="absolute right-2 bottom-2"><Menu label={t('areas.assign')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>{() => <ContentAreaMenuItem content={content} />}</Menu></span> : null;
}

export function ContentInlineMenu({ content, available = true, className = '' }: { content: AreaContent; available?: boolean; className?: string }) {
  const rights = useRights(), enabled = useTaskAreaDropEnabled();
  return available && enabled && rights.edit && !rights.guest && content.item.version > 0 ? <span className={`shrink-0 ${className}`}><Menu label={t('areas.assign')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>{() => <ContentAreaMenuItem content={content} />}</Menu></span> : null;
}
