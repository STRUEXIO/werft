import type { FormerMemberDto } from '@werft/contracts';
import { t } from '../i18n/index.js';

/**
 * Former members and guests (P21): their names remain readable as a snapshot – on comments, posts, versions
 * `nameOr` Then return to “unknown”.
 */
const former = new Map<string, FormerMemberDto>();

export function rememberFormer(list: FormerMemberDto[] | undefined) {
  for (const f of list ?? []) former.set(f.userId, f);
}

/** Name from the current membership list, otherwise snapshot ("... (former guest)"), otherwise "Unknown" */
export function nameOr(names: ReadonlyMap<string, string>, id: string | null | undefined): string {
  if (id && names.has(id)) return names.get(id)!;
  // P22: co-written via a release link
  if (id?.startsWith('~')) return t('former.link', { name: id.slice(1) });
  const f = id ? former.get(id) : undefined;
  return f ? t(f.guest ? 'former.guest' : 'former.member', { name: f.name }) : t('comment.unknown');
}
