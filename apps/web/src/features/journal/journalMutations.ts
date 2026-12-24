import type { JournalEntryDto, LinkKind } from '@werft/contracts';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
export function saveJournal(entry: JournalEntryDto, source?: { kind: LinkKind; id: string }, draftKey?: string) {
  const opId = newOpId();
  const { title, kind, occurredOn, areaId, body, bodyDoc, internal } = entry;
  const fields = { title, kind, occurredOn, areaId, body, bodyDoc, internal, attachmentIds: entry.attachments.map(a => a.id) };
  return outbox.enqueue<JournalEntryDto>({ opId, projectId: entry.projectId, kind: 'journal.save', method: entry.version ? 'PATCH' : 'POST',
    meta: { draftKey }, url: entry.version ? `/api/journal/${entry.id}` : `/api/projects/${entry.projectId}/journal`,
    body: { opId, ...fields, ...(entry.version ? { expectedVersion: entry.version } : { id: entry.id, ...(source ? { source } : {}) }) }, overlay: { type: 'journal', entry } });
}
export function archiveJournal(entry: JournalEntryDto, archived: boolean) {
  const opId = newOpId();
  void outbox.enqueue({ opId, projectId: entry.projectId, kind: 'journal.save', method: 'PATCH', url: `/api/journal/${entry.id}`, body: { opId, expectedVersion: entry.version, archived }, overlay: { type: 'journal', entry: { ...entry, archived } } }).catch(() => {});
}
