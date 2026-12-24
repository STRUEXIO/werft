import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiMinutesDto, AiStatusDto, ImportTasksResult, MinutesContent, PageDto, ProjectEventDto } from '@werft/contracts';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice } from '../../ui/ui.js';
import { createPage } from '../docs/docActions.js';
import { modelOf } from './aiModel.js';

type Group = 'discussed' | 'decisions' | 'open' | 'tasks';
const GROUPS: Group[] = ['discussed', 'decisions', 'tasks', 'open'];

/**
 * ADR 0313: minutes assistant at an event (stage 1 – notes or a pasted transcript). Preview with every point ticked;
 * „Protokoll anlegen“ creates the ticked tasks through the normal import, then the protocol note linked to the event
 * (normal page creation with the meeting template, sections filled). Nothing is sent to anyone.
 */
export function AiMinutes({ event: e, projectId, pages, me, status, onCreated, onClose }: { event: ProjectEventDto; projectId: string; pages: PageDto[]; me: string; status: AiStatusDto; onCreated: (pageId: string) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [r, setR] = useState<AiMinutesDto | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [people, setPeople] = useState(true);
  const [busy, setBusy] = useState(false);
  const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  async function run() {
    setBusy(true);
    try {
      setR(await api.post<AiMinutesDto>(`/api/projects/${projectId}/ai/minutes`, { eventId: e.id, text: text.trim() }));
      setOff(new Set());
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  const on = (g: Group, i: number) => !off.has(`${g}:${i}`);
  const toggle = (g: Group, i: number, v: boolean) => {
    const n = new Set(off);
    if (v) n.delete(`${g}:${i}`);
    else n.add(`${g}:${i}`);
    setOff(n);
  };
  async function create() {
    if (!r) return;
    const pick = <T,>(g: Group, xs: T[]) => xs.filter((_, i) => on(g, i));
    const tasks = pick('tasks', r.tasks);
    setBusy(true);
    try {
      if (tasks.length) {
        const ids = people ? [...new Set(tasks.map((x) => x.assigneeId).filter((x): x is string => !!x))] : [];
        await api.post<ImportTasksResult>(`/api/projects/${projectId}/tasks/import`, {
          opId: newOpId(),
          source: 'text',
          memberMap: Object.fromEntries(ids.map((id) => [id, id])),
          plan: {
            columns: [{ key: 'c', title: 'Offen' }],
            labels: [],
            members: ids.map((id) => ({ key: id, name: tasks.find((x) => x.assigneeId === id)?.assigneeName ?? id })),
            tasks: tasks.map((x, i) => ({ key: `k${i}`, columnKey: 'c', title: x.title, description: x.note ?? '', dueDate: x.due, memberKeys: people && x.assigneeId ? [x.assigneeId] : [] })),
          },
        });
        void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
      }
      const minutes: MinutesContent = {
        discussed: pick('discussed', r.discussed),
        decisions: pick('decisions', r.decisions),
        tasks: tasks.map((x) => [x.title, x.due ? t('aiExtract.due', { day: formatDue(x.due) }) : '', people && x.assigneeName ? x.assigneeName : ''].filter(Boolean).join(' · ')),
        open: pick('open', r.open),
      };
      const id = createPage(projectId, pages, null, me, e.title, e.areaId, { template: 'meeting', noteDate: e.startDay ?? null, eventId: e.id, minutes });
      toast(tasks.length ? t('aiMinutes.doneTasks', { n: tasks.length }) : t('aiMinutes.done'), { kind: 'success' });
      onCreated(id);
    } catch (x) {
      fail(x);
      setBusy(false);
    }
  }
  const lists: Record<Group, string[]> = r ? { discussed: r.discussed, decisions: r.decisions, open: r.open, tasks: r.tasks.map((x) => [x.title, x.due ? t('aiExtract.due', { day: formatDue(x.due) }) : '', people && x.assigneeName ? x.assigneeName : ''].filter(Boolean).join(' · ')) } : { discussed: [], decisions: [], open: [], tasks: [] };
  return (
    <Sheet open onClose={onClose} title={t('aiMinutes.title', { title: e.title })}>
      <div className="space-y-4" data-ai-minutes="">
        <Notice kind="info"><span data-ai-host="">{t('aiMinutes.notice', { host: status.host ?? '', model: modelOf(status, 'reading') })}</span></Notice>
        <label className="block text-sm font-medium" htmlFor="ai-minutes-text">{t('aiMinutes.label')}</label>
        <textarea id="ai-minutes-text" value={text} onChange={(x) => setText(x.target.value)} rows={10} maxLength={30_000} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" placeholder={t('aiMinutes.placeholder')} data-ai-minutes-text="" />
        <p className="text-xs text-zinc-500">{t('aiMinutes.consent')}</p>
        <Button variant={r ? 'secondary' : 'primary'} busy={busy && !r} disabled={text.trim().length < 20 || busy} onClick={() => void run()} data-ai-minutes-run="">
          <Sparkles className="size-4" aria-hidden />
          {t(r ? 'aiMinutes.again' : 'aiMinutes.run')}
        </Button>
        {r && (
          <div className="space-y-3" data-ai-minutes-result="">
            {GROUPS.filter((g) => lists[g].length).map((g) => (
              <section key={g} className="space-y-1" data-ai-minutes-group={g}>
                <h3 className="text-sm font-semibold">{t(`aiMinutes.g.${g}` as MessageKey)}</h3>
                <ul className="space-y-1">
                  {lists[g].map((x, i) => (
                    <li key={i}>
                      <label className="flex min-h-11 items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-1 size-4" checked={on(g, i)} onChange={(v) => toggle(g, i, v.target.checked)} />
                        <span>{x}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {r.tasks.some((x) => x.assigneeId) && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={people} onChange={(v) => setPeople(v.target.checked)} />
                {t('aiExtract.people')}
              </label>
            )}
            <p className="text-xs text-zinc-500">{t('aiMinutes.check', { model: r.model })}</p>
            <Button variant="primary" busy={busy} onClick={() => void create()} data-ai-minutes-create="">{t('aiMinutes.create')}</Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
