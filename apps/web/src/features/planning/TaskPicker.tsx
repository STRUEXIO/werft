import { useState } from 'react';
import type { PlanCandidate, PlanItem } from '@werft/domain';
import { matchingTasks, plannedTaskIds } from './selection';
import { p } from './labels';
import { locale } from '../../i18n/index.js';

export function TaskPicker({ tasks, items, selected, onSelect, onFree }: {
  tasks: PlanCandidate[]; items: PlanItem[]; selected: string;
  onSelect: (task: PlanCandidate) => void; onFree: () => void;
}) {
  const [search, setSearch] = useState(''), [context, setContext] = useState('');
  const [planning, setPlanning] = useState('all'), [limit, setLimit] = useState(50);
  const planned = plannedTaskIds(items);
  const matches = matchingTasks(tasks, search, context, planning, planned);
  const contexts = [...new Map(tasks.filter(t => t.active).map(t => [t.contextId, t.context])).entries()].sort((a,b) => a[1].localeCompare(b[1], locale));
  return <section className="plan-task-picker plan-form" aria-label={p('chooseTask')}>
    <h3>{p('chooseTask')}</h3>
    <label>{p('search')}<input type="search" value={search} onChange={e => { setSearch(e.target.value); setLimit(50); }} /></label>
    <div className="plan-fields">
      <label>{p('contextFilter')}<select aria-label={p('contextFilter')} value={context} onChange={e => { setContext(e.target.value); setLimit(50); }}>
        <option value="">{p('allContexts')}</option>{contexts.map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>{p('plannedFilter')}<select aria-label={p('plannedFilter')} value={planning} onChange={e => { setPlanning(e.target.value); setLimit(50); }}>
        <option value="all">{p('allTasks')}</option><option value="unplanned">{p('withoutBlock')}</option><option value="planned">{p('withBlock')}</option>
      </select></label>
    </div>
    <p className="plan-muted" role="status">{matches.length} {p('results')}</p>
    <ul className="plan-task-results">
      {matches.slice(0,limit).map(task => <li key={task.id}><button type="button" className="plan-task-row" aria-pressed={selected === task.id} onClick={() => onSelect(task)}>
        <strong>{task.title}</strong><small>{task.context}</small>
        <small>{[task.due ? `${p('due')}: ${new Date(task.due.slice(0,10) + 'T12:00:00Z').toLocaleDateString(locale,{timeZone:'UTC'})}` : '', task.estimate ? `${task.estimate} ${p('minutes')}` : ''].filter(Boolean).join(' · ')}</small>
        {planned.has(task.id) && <small>{p('plannedInView')}</small>}
      </button></li>)}
    </ul>
    {!matches.length && <p>{p('noTasks')}</p>}
    {matches.length > limit && <button type="button" onClick={() => setLimit(limit + 50)}>{p('moreTasks')}</button>}
    <button type="button" onClick={onFree}>{p('freeBlock')}</button>
  </section>;
}
