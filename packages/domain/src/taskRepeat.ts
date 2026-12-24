import { addDays, daysBetween, isPlausibleDay, weekday, type Repeat } from './dates.js';

const LAST_DAY='2999-12-31';
const pad=(n:number)=>String(n).padStart(2,'0');
const monthDay=(y:number,m:number,d:number)=>`${y}-${pad(m)}-${pad(d)}`;
const lastDay=(y:number,m:number)=>new Date(Date.UTC(y,m,0)).getUTCDate();
type HolidayCheck=(day:string)=>boolean;
const working=(day:string,holiday:HolidayCheck)=>weekday(day)!==0&&weekday(day)!==6&&!holiday(day);

function workday(day:string,direction:1|-1,holiday:HolidayCheck):string|null {
  for(let i=0;i<366;i++,day=addDays(day,direction)) {
    if(!isPlausibleDay(day))return null;
    if(working(day,holiday))return day;
  }
  return null;
}

function inMonth(y:number,m:number,r:Repeat,anchor:string,holiday:HolidayCheck):string[] {
  const end=lastDay(y,m),first=monthDay(y,m,1),last=monthDay(y,m,end);
  if(r.monthEnd==='last')return [last];
  if(r.monthEnd){const day=workday(r.monthEnd==='firstWorkday'?first:last,r.monthEnd==='firstWorkday'?1:-1,holiday);return day?.slice(0,7)===first.slice(0,7)?[day]:[];}
  if(r.monthWeek){
    const {weekday:wd,occurrence}=r.monthWeek;
    const day=occurrence==='last'?addDays(last,-((weekday(last)-wd+7)%7)):addDays(first,(wd-weekday(first)+7)%7+7*(occurrence-1));
    return day.slice(0,7)===first.slice(0,7)?[day]:[];
  }
  return [...new Set((r.monthDays??[Number(anchor.slice(8))]).flatMap(d=>d>end&&r.missingDay==='skip'?[]:[monthDay(y,m,Math.min(d,end))]))].sort();
}

/** Generate nominal dates first, independently of weekend adjustment and exceptions. */
function* candidates(from:string,r:Repeat,lower:string,holiday:HolidayCheck):Generator<string> {
  const anchor=r.anchor??from;
  // Adjustment is bounded to one year, so dates before this cannot produce a future occurrence.
  const seek=addDays(lower,-366);
  if(r.unit==='day'){
    for(let k=Math.max(1,Math.floor(daysBetween(anchor,seek)/r.interval));;k++){
      const day=addDays(anchor,k*r.interval);if(day>LAST_DAY)return;if(day>from)yield day;
    }
  }else if(r.unit==='workday'){
    let day=from;
    while(day<LAST_DAY){
      for(let n=0;n<r.interval;n++){const next=workday(addDays(day,1),1,holiday);if(!next)return;day=next;}
      yield day;
    }
  }else if(r.unit==='week'){
    const monday=addDays(anchor,-((weekday(anchor)+6)%7));
    const days=[...(r.weekdays??[weekday(anchor)])].sort((a,b)=>(a+6)%7-(b+6)%7);
    for(let k=Math.max(0,Math.floor(daysBetween(monday,seek)/(7*r.interval)));;k++){
      const start=addDays(monday,k*7*r.interval);if(start>LAST_DAY)return;
      for(const wd of days){const day=addDays(start,(wd+6)%7);if(day>LAST_DAY)return;if(day>from)yield day;}
    }
  }else{
    const ay=Number(anchor.slice(0,4)),am=Number(anchor.slice(5,7)),sy=Number(seek.slice(0,4)),sm=Number(seek.slice(5,7));
    const distance=r.unit==='year'?sy-ay:(sy-ay)*12+sm-am;
    for(let k=Math.max(0,Math.floor(distance/r.interval));;k++){
      const absolute=r.unit==='year'?(ay+k*r.interval)*12:ay*12+am-1+k*r.interval;
      const y=Math.floor(absolute/12);if(y>2999)return;
      const months=r.unit==='year'?[...(r.months??[am])].sort((a,b)=>a-b):[absolute%12+1];
      for(const m of months)for(const day of inMonth(y,m,r,anchor,holiday)){
        // Existing monthly weekday rules advance to the following month, even if the current date differs.
        if(r.unit==='month'&&r.monthWeek&&!r.cursor&&day.slice(0,7)===from.slice(0,7))continue;
        if(day>from)yield day;
      }
    }
  }
}

export interface TaskRepeatOccurrence { dueDate:string; nominalDate:string; repeat:Repeat|null }

/** One successor at completion; missed and excluded dates never consume the remaining count. */
export function nextTaskRepeat(task:{dueDate:string|null;repeat:Repeat|null},today:string,isHoliday:HolidayCheck=()=>false):TaskRepeatOccurrence|null {
  const r=task.repeat;if(!r||(r.remaining!==undefined&&r.remaining<1))return null;
  const from=r.basis==='due'?(r.cursor??task.dueDate??today):today;
  const rule=r.basis==='due'?r:{...r,anchor:undefined,cursor:undefined};
  const previous=r.basis==='due'?(task.dueDate??from):from;
  for(const nominal of candidates(from,rule,today,isHoliday)){
    if(r.until&&nominal>addDays(r.until,366))return null;
    if(r.exceptions?.includes(nominal))continue;
    let due=nominal;
    if(r.nonWorking&&!working(due,isHoliday)){
      if(r.nonWorking==='skip')continue;
      const adjusted=workday(due,r.nonWorking==='next'?1:-1,isHoliday);if(!adjusted)continue;due=adjusted;
    }
    if(due<=previous||due<today||r.exceptions?.includes(due))continue;
    if(r.until&&due>r.until){
      // Previous-workday adjustment can reorder adjacent nominal dates; keep searching inside the bounded range.
      if(r.nonWorking==='previous')continue;
      return null;
    }
    const remaining=r.remaining===undefined?undefined:r.remaining-1;
    const phase=r.basis==='due'&&(r.unit==='month'||r.unit==='year'||r.weekdays||r.nonWorking);
    return {dueDate:due,nominalDate:nominal,repeat:remaining===0?null:{...r,...(phase?{anchor:r.anchor??task.dueDate??today,cursor:nominal}:{}),...(remaining===undefined?{}:{remaining})}};
  }
  return null;
}

export function taskRepeatPreview(task:{dueDate:string|null;repeat:Repeat|null},today:string,isHoliday?:HolidayCheck,count=5):string[]{
  const dates:string[]=[];let current=task;
  for(let i=0;i<count;i++){const next=nextTaskRepeat(current,today,isHoliday);if(!next)break;dates.push(next.dueDate);current={dueDate:next.dueDate,repeat:next.repeat};if(current.repeat?.basis==='done')break;}
  return dates;
}

/** A copied project starts its own phase; date-bound limits and exceptions follow the project shift. */
export function copyTaskRepeat(repeat:Repeat|null,shiftDays=0):Repeat|null {
  if(!repeat)return null;
  const {anchor,cursor:_cursor,...rule}=repeat;
  const preserveDay=!shiftDays&&anchor&&!rule.monthDays&&!rule.monthWeek&&!rule.monthEnd&&(rule.unit==='month'||rule.unit==='year');
  return {...rule,...(preserveDay?{monthDays:[Number(anchor.slice(8))]}:{}),...(rule.until?{until:addDays(rule.until,shiftDays)}:{}),...(rule.exceptions?{exceptions:rule.exceptions.map(day=>addDays(day,shiftDays))}:{})};
}
