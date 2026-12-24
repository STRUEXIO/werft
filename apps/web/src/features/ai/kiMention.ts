import type { ProjectMemberDto } from '@werft/contracts';

/** ADR 0324/0327: „KI“ as a pseudo member in the @ suggestions; picked it becomes `<@ki>` */
export const KI_MEMBER: ProjectMemberDto = { userId: 'ki', name: 'KI', email: '', role: 'member', version: 1, image: null };
/** „@KI“ or „@AI“ typed as its own word */
export const KI_TEXT = /(^|[\s(„"'])@(KI|AI)(?![\p{L}\p{N}_])/iu;
export const asksKi = (body: string) => body.includes('<@ki>') || KI_TEXT.test(body);

type Item = { id: string; body: string; createdAt: string; bot?: string | null; questionId?: string | null };
/** The latest question to the KI (up to 3 minutes old) has no answer yet */
export function waitingForKiIn(items: Item[], now = Date.now()) {
  const asked = [...items].reverse().find((c) => !c.bot && !c.id.startsWith('tmp-') && asksKi(c.body));
  return !!asked && now - Date.parse(asked.createdAt) < 180_000 && !items.some((c) => c.bot && c.questionId === asked.id);
}
