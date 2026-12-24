import {describe,expect,it} from 'vitest';
import {copyTaskRepeat,holidayCheck,nextTaskRepeat,taskRepeatPreview,type Repeat} from './index.js';

const rule=(patch:Partial<Repeat>={}):Repeat=>({unit:'month',interval:1,basis:'due',...patch});
const preview=(dueDate:string,repeat:Repeat,today=dueDate,count=5)=>taskRepeatPreview({dueDate,repeat},today,holidayCheck('DE-BW'),count);

describe('flexible task recurrence',()=>{
  it('starts independent copies without losing a clamped calendar day and shifts end/exception dates',()=>{
    const source=rule({anchor:'2027-01-31',cursor:'2027-02-28',until:'2027-12-31',exceptions:['2027-03-31']});
    const copy=copyTaskRepeat(source)!;expect(copy).toEqual(rule({monthDays:[31],until:'2027-12-31',exceptions:['2027-03-31']}));
    expect(preview('2027-02-28',copy,'2027-02-28',1)).toEqual(['2027-04-30']);
    const shifted=copyTaskRepeat(source,1)!;expect(shifted).toEqual(rule({until:'2028-01-01',exceptions:['2027-04-01']}));
    expect(preview('2027-03-01',shifted,'2027-03-01',1)).toEqual(['2027-05-01']);
  });
  it('keeps selected weekdays in the same active week and skips intervening weeks',()=>{
    expect(preview('2027-01-04',rule({unit:'week',interval:2,weekdays:[1,4]}))).toEqual(['2027-01-07','2027-01-18','2027-01-21','2027-02-01','2027-02-04']);
  });
  it('counts working days using the workspace holiday calendar',()=>{
    expect(preview('2026-12-24',rule({unit:'workday'}))[0]).toBe('2026-12-28');
    expect(preview('2026-12-23',rule({unit:'workday',interval:2}))[0]).toBe('2026-12-28');
    expect(nextTaskRepeat({dueDate:'2026-12-24',repeat:rule({unit:'workday'})},'2026-12-24',holidayCheck('none'))?.dueDate).toBe('2026-12-25');
  });
  it('supports several calendar days and deduplicates dates clamped to month end',()=>{
    expect(preview('2027-01-01',rule({monthDays:[1,15,30,31]}),'2027-01-01',7)).toEqual(['2027-01-15','2027-01-30','2027-01-31','2027-02-01','2027-02-15','2027-02-28','2027-03-01']);
  });
  it('preserves the original 31st through short months, including legacy rules',()=>{
    expect(preview('2027-01-31',rule())).toEqual(['2027-02-28','2027-03-31','2027-04-30','2027-05-31','2027-06-30']);
    expect(preview('2027-01-31',rule({monthDays:[31],missingDay:'skip'}))).toEqual(['2027-03-31','2027-05-31','2027-07-31','2027-08-31','2027-10-31']);
  });
  it('restores leap days and can skip non-leap years',()=>{
    expect(preview('2028-02-29',rule({unit:'year'}))).toEqual(['2029-02-28','2030-02-28','2031-02-28','2032-02-29','2033-02-28']);
    expect(preview('2028-02-29',rule({unit:'year',missingDay:'skip'}),'2028-02-29',2)).toEqual(['2032-02-29','2036-02-29']);
  });
  it('skips months without a fifth weekday instead of drifting into the following month',()=>{
    expect(preview('2027-01-01',rule({monthWeek:{weekday:3,occurrence:5}}),'2027-01-01',3)).toEqual(['2027-03-31','2027-06-30','2027-09-29']);
  });
  it('supports selected months and weekday rules within an annual interval',()=>{
    expect(preview('2027-01-01',rule({unit:'year',interval:2,months:[3,9],monthWeek:{weekday:3,occurrence:3}}))).toEqual(['2027-03-17','2027-09-15','2029-03-21','2029-09-19','2031-03-19']);
  });
  it('supports the last calendar day and first/last working day',()=>{
    expect(preview('2027-01-01',rule({monthEnd:'last'}),'2027-01-01',3)).toEqual(['2027-01-31','2027-02-28','2027-03-31']);
    expect(preview('2027-01-01',rule({monthEnd:'firstWorkday'}),'2027-01-01',2)).toEqual(['2027-01-04','2027-02-01']);
    expect(preview('2027-01-01',rule({monthEnd:'lastWorkday'}),'2027-01-01',2)).toEqual(['2027-01-29','2027-02-26']);
  });
  it('keeps nominal month ends when due dates move into the following month',()=>{
    expect(preview('2026-12-31',rule({monthDays:[31],nonWorking:'next'}))).toEqual(['2027-02-01','2027-03-01','2027-03-31','2027-04-30','2027-05-31']);
    expect(preview('2026-12-31',rule({monthDays:[31],nonWorking:'previous'}),'2026-12-31',3)).toEqual(['2027-01-29','2027-02-26','2027-03-31']);
  });
  it('deduplicates daily dates shifted to the same working day',()=>{
    expect(preview('2027-01-29',rule({unit:'day',nonWorking:'next'}),'2027-01-29',3)).toEqual(['2027-02-01','2027-02-02','2027-02-03']);
    expect(preview('2027-01-29',rule({unit:'day',nonWorking:'skip'}),'2027-01-29',2)).toEqual(['2027-02-01','2027-02-02']);
  });
  it('excludes nominal and adjusted dates without consuming the remaining count',()=>{
    for(const day of ['2027-01-31','2027-02-01'])expect(preview('2026-12-31',rule({monthDays:[31],nonWorking:'next',exceptions:[day],remaining:2}))).toEqual(['2027-03-01','2027-03-31']);
  });
  it('treats the end date as inclusive for the actual due date',()=>{
    expect(preview('2027-01-04',rule({unit:'day',until:'2027-01-06'}))).toEqual(['2027-01-05','2027-01-06']);
    expect(preview('2026-12-31',rule({monthDays:[31],nonWorking:'next',until:'2027-01-31'}))).toEqual([]);
    expect(preview('2026-12-31',rule({monthDays:[31],nonWorking:'previous',until:'2027-01-29'}))).toEqual(['2027-01-29']);
  });
  it('limits additional tasks and clears recurrence on the final successor',()=>{
    const first=nextTaskRepeat({dueDate:'2027-01-01',repeat:rule({unit:'day',remaining:2})},'2027-01-10')!;
    expect(first).toMatchObject({dueDate:'2027-01-10',repeat:{remaining:1}});
    const last=nextTaskRepeat(first,'2027-01-10')!;expect(last).toMatchObject({dueDate:'2027-01-11',repeat:null});
    expect(nextTaskRepeat(last,'2027-01-11')).toBeNull();
  });
  it('bases completion-relative rules on today and previews only the next dependent date',()=>{
    expect(preview('2020-01-01',rule({unit:'week',weekdays:[1,4],basis:'done'}),'2027-01-04')).toEqual(['2027-01-07']);
  });
  it('skips more than a thousand missed occurrences and stops at the supported date boundary',()=>{
    expect(preview('1900-01-01',rule({unit:'day'}),'2027-01-01',1)).toEqual(['2027-01-01']);
    expect(preview('2999-12-31',rule({unit:'day'}))).toEqual([]);
    expect(preview('2999-12-30',rule({unit:'year',interval:99}))).toEqual([]);
  });
});
