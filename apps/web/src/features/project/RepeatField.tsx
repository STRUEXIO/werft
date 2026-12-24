import '../../i18n/deLazy.js';
import { useState } from 'react';
import { addMonths,REPEAT_UNITS,taskRepeatPreview,weekday,weekdayPosition,type Repeat,type RepeatUnit } from '@werft/domain';
import type { TaskDto } from '@werft/contracts';
import { formatDue,t } from '../../i18n/index.js';
import { Button,Input,Select } from '../../ui/ui.js';
import { repeatMonthName,repeatWeekdayName } from './repeat.js';
import { editedRepeat,useRepeatCalendar } from './repeatSchedule.js';

export function RepeatField({task,onSave}:{task:TaskDto;onSave:(rule:Repeat|null)=>void}){
  const r=task.repeat,calendar=useRepeatCalendar(task.projectId);
  const [exception,setException]=useState('');
  const reference=task.dueDate??calendar.today;
  const anchor=r?.basis==='done'?calendar.today:r?.anchor??reference,anchorDay=Number(anchor.slice(8)),anchorMonth=Number(anchor.slice(5,7));
  const save=(rule:Repeat|null)=>onSave(rule?editedRepeat(r,rule):null);
  const dates=r?taskRepeatPreview(task,calendar.today,calendar.isHoliday):[];
  const monthly=r?.unit==='month'||r?.unit==='year';
  const end=r?.until?'until':r?.remaining!==undefined?'remaining':'never';
  const mode=r?.monthWeek?'weekday':r?.monthEnd??'day';
  return <div className="min-w-0 space-y-3 sm:col-span-2" data-task-repeat="">
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
      <label className="block min-w-0 space-y-2"><span className="text-sm font-medium">{t('repeat.label')}</span>
        <Select aria-label={t('repeat.label')} className="w-full min-w-0" value={r?.unit??''} onChange={event=>{
          const unit=event.target.value as RepeatUnit;
          if(!unit)return save(null);
          const date=r?.basis==='done'?calendar.today:reference,day=Number(date.slice(8)),month=Number(date.slice(5,7));
          const common={unit,interval:r?.interval??1,basis:r?.basis??'due' as const,...(r?.until?{until:r.until}:{}),...(r?.remaining?{remaining:r.remaining}:{}),...(r?.exceptions?{exceptions:r.exceptions}:{})};
          save({...common,...(unit==='month'||unit==='year'?{monthDays:[day]}:{}),...(unit==='week'?{weekdays:[weekday(date)]}:{}),...(unit==='year'?{months:[month]}:{})});
        }}><option value="">{t('repeat.never')}</option>{REPEAT_UNITS.map(unit=><option key={unit} value={unit}>{t(`repeat.unit.${unit}`)}</option>)}</Select>
      </label>
      {r&&<>
        <label className="flex items-center gap-2 text-sm">{t('repeat.every')}
          <Input key={`${task.id}-${r.interval}`} type="number" min={1} max={99} aria-label={t('repeat.interval')} defaultValue={r.interval} className="max-w-20" onBlur={event=>{const interval=Math.round(Number(event.target.value));if(interval>=1&&interval<=99&&interval!==r.interval)save({...r,interval});else event.target.value=String(r.interval);}} onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/>{t(`repeat.units.${r.unit}`)}
        </label>
        <Select aria-label={t('repeat.basis')} value={r.basis} onChange={event=>save({...r,basis:event.target.value as Repeat['basis']})}><option value="due">{t('repeat.basis.due')}</option><option value="done">{t('repeat.basis.done')}</option></Select>
      </>}
    </div>
    {r?.unit==='week'&&<fieldset className="space-y-2"><legend className="text-sm font-medium">{t('repeat.weekdays')}</legend><div className="flex flex-wrap gap-2">{[1,2,3,4,5,6,0].map(day=>{
      const selected=r.weekdays??[weekday(anchor)],checked=selected.includes(day);
      return <label key={day} className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 px-3 text-sm dark:border-zinc-800"><input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={checked} disabled={checked&&selected.length===1} onChange={()=>save({...r,weekdays:(checked?selected.filter(x=>x!==day):[...selected,day]).sort((a,b)=>(a+6)%7-(b+6)%7)})}/>{repeatWeekdayName(day)}</label>;
    })}</div></fieldset>}
    {r?.unit==='year'&&<fieldset className="space-y-2"><legend className="text-sm font-medium">{t('repeat.months')}</legend><div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{Array.from({length:12},(_,i)=>i+1).map(month=>{
      const selected=r.months??[anchorMonth],checked=selected.includes(month);
      return <label key={month} className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 px-3 text-sm dark:border-zinc-800"><input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={checked} disabled={checked&&selected.length===1} onChange={()=>save({...r,months:(checked?selected.filter(x=>x!==month):[...selected,month]).sort((a,b)=>a-b)})}/>{repeatMonthName(month)}</label>;
    })}</div></fieldset>}
    {r&&monthly&&<div className="space-y-2">
      <Select className="w-full min-w-0" aria-label={t('repeat.monthlyMode')} value={mode} onChange={event=>{
        const {monthWeek:_week,monthDays:_days,monthEnd:_end,missingDay:_missing,...base}=r;
        const position=weekdayPosition(anchor),value=event.target.value;
        save(value==='weekday'?{...base,monthWeek:{weekday:position.weekday,occurrence:position.n>4?'last':position.n as 1|2|3|4}}:value==='day'?{...base,monthDays:[anchorDay]}:{...base,monthEnd:value as Repeat['monthEnd']});
      }}><option value="day">{t('repeat.calendarDay')}</option><option value="weekday">{t('repeat.monthWeek')}</option><option value="last">{t('repeat.last')}</option><option value="firstWorkday">{t('repeat.firstWorkday')}</option><option value="lastWorkday">{t('repeat.lastWorkday')}</option></Select>
      {r.monthWeek&&<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Select aria-label={t('repeat.occurrence')} value={r.monthWeek.occurrence} onChange={event=>save({...r,monthWeek:{...r.monthWeek!,occurrence:event.target.value==='last'?'last':Number(event.target.value) as 1|2|3|4|5}})}>{([1,2,3,4,5,'last'] as const).map(value=><option key={value} value={value}>{t(`repeat.ordinal.${value}`)}</option>)}</Select>
        <Select aria-label={t('repeat.weekday')} value={r.monthWeek.weekday} onChange={event=>save({...r,monthWeek:{...r.monthWeek!,weekday:Number(event.target.value)}})}>{[1,2,3,4,5,6,0].map(value=><option key={value} value={value}>{repeatWeekdayName(value)}</option>)}</Select>
      </div>}
      {r.monthWeek?.occurrence===5&&<p className="text-xs text-zinc-500">{t('repeat.fifthHint')}</p>}
      {mode==='day'&&<>
        <label className="block space-y-2 text-sm"><span>{t('repeat.monthDays')}</span><Input key={`${task.id}-${r.monthDays?.join(',')??anchorDay}`} className="w-full" aria-label={t('repeat.monthDays')} defaultValue={(r.monthDays??[anchorDay]).join(', ')} inputMode="decimal" onChange={event=>event.target.setCustomValidity('')} onBlur={event=>{
          const values=event.target.value.split(/[,;\s]+/).filter(Boolean).map(Number),valid=values.length>0&&values.every(x=>Number.isInteger(x)&&x>=1&&x<=31)&&new Set(values).size===values.length;
          if(!valid){event.target.setCustomValidity(t('repeat.invalidDays'));event.target.reportValidity();return;}
          const days=values.sort((a,b)=>a-b);if(days.join(',')!==(r.monthDays??[anchorDay]).join(','))save({...r,monthDays:days});
        }} onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/></label>
        <Select className="w-full min-w-0" aria-label={t('repeat.missingDay')} value={r.missingDay??'last'} onChange={event=>save({...r,missingDay:event.target.value as Repeat['missingDay']})}><option value="last">{t('repeat.missingLast')}</option><option value="skip">{t('repeat.missingSkip')}</option></Select>
      </>}
    </div>}
    {r&&<>
      <details className="min-w-0 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" data-repeat-advanced=""><summary className="min-h-11 cursor-pointer text-sm font-medium">{t('repeat.advanced')}{(r.until||r.remaining||r.nonWorking||r.exceptions?.length)?` · ${t('repeat.configured')}`:''}</summary><div className="mt-3 space-y-3">
        {r.unit!=='workday'&&<label className="block space-y-2 text-sm"><span>{t('repeat.nonWorking')}</span><Select className="w-full min-w-0" aria-label={t('repeat.nonWorking')} value={r.nonWorking??'keep'} onChange={event=>{const {nonWorking:_previous,...base}=r;save(event.target.value==='keep'?base:{...base,nonWorking:event.target.value as Repeat['nonWorking']});}}><option value="keep">{t('repeat.keep')}</option><option value="skip">{t('repeat.skip')}</option><option value="next">{t('repeat.nextWorkday')}</option><option value="previous">{t('repeat.previousWorkday')}</option></Select></label>}
        <label className="block space-y-2 text-sm"><span>{t('repeat.end')}</span><Select className="w-full" aria-label={t('repeat.end')} value={end} onChange={event=>{const {until:_until,remaining:_remaining,...base}=r;save({...base,...(event.target.value==='until'?{until:addMonths(reference,12)}:event.target.value==='remaining'?{remaining:10}:{})});}}><option value="never">{t('repeat.noEnd')}</option><option value="until">{t('repeat.until')}</option><option value="remaining">{t('repeat.limited')}</option></Select></label>
        {r.until&&<label className="block space-y-2 text-sm"><span>{t('repeat.endDate')}</span><Input className="w-full min-w-0" type="date" aria-label={t('repeat.endDate')} value={r.until} onChange={event=>{if(event.target.value)save({...r,until:event.target.value});}}/></label>}
        {r.remaining!==undefined&&<label className="block space-y-2 text-sm"><span>{t('repeat.remaining')}</span><Input key={`${task.id}-${r.remaining}`} type="number" className="w-full" min={1} max={9999} aria-label={t('repeat.remaining')} defaultValue={r.remaining} onBlur={event=>{const remaining=Number(event.target.value);if(Number.isInteger(remaining)&&remaining>=1&&remaining<=9999&&remaining!==r.remaining)save({...r,remaining});else event.target.value=String(r.remaining);}} onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/><span className="block text-xs text-zinc-500">{t('repeat.remainingHint')}</span></label>}
        <div className="space-y-2"><label className="block text-sm" htmlFor={`repeat-exception-${task.id}`}>{t('repeat.exception')}</label><div className="flex min-w-0 flex-wrap gap-2"><Input id={`repeat-exception-${task.id}`} className="min-w-0 flex-1" type="date" value={exception} onChange={event=>setException(event.target.value)}/><Button disabled={!exception||r.exceptions?.includes(exception)||(r.exceptions?.length??0)>=366} onClick={()=>{save({...r,exceptions:[...(r.exceptions??[]),exception].sort()});setException('');}}>{t('repeat.addException')}</Button></div>
          {!!r.exceptions?.length&&<ul className="flex flex-wrap gap-2">{r.exceptions.map(day=><li key={day}><button type="button" className="min-h-11 rounded-lg border border-zinc-200 px-3 text-sm dark:border-zinc-800" aria-label={t('repeat.removeException',{date:formatDue(day,calendar.today)})} onClick={()=>save({...r,exceptions:r.exceptions!.filter(x=>x!==day)})}>{formatDue(day,calendar.today)} ×</button></li>)}</ul>}
          <p className="text-xs text-zinc-500">{t('repeat.exceptionsHint')}</p>
        </div>
      </div></details>
      <p className="text-xs text-zinc-500">{t('repeat.calendarHint')}</p><p className="text-xs text-zinc-500">{t('repeat.hint')}</p>
      <p className="text-sm" data-repeat-next="">{dates.length?t('repeat.preview',{date:dates.map(day=>formatDue(day,calendar.today)).join(' · ')}):t('repeat.finished')}</p>
      {r.basis==='done'&&<p className="text-xs text-zinc-500">{t('repeat.donePreview')}</p>}
    </>}
  </div>;
}
