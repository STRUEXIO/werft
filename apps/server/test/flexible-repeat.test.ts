import {beforeAll,expect,it} from 'vitest';
import {addDays,todayIn} from '@werft/domain';
import type {TaskDto} from '@werft/contracts';
import {client,dbDescribe,makeApp,op,resetDatabase,setupInstance} from './helpers.js';

dbDescribe('flexible task recurrence integration',()=>{
  let app:Awaited<ReturnType<typeof makeApp>>,cookie:string,ws:string,pid:string;
  const api=()=>client(app,cookie);
  const create=async(title:string,dueDate='2028-01-03')=>(await api().post(`/api/projects/${pid}/tasks`,{opId:op(),title,dueDate})).data as TaskDto;
  const update=async(task:TaskDto,patch:Record<string,unknown>)=>{const r=await api().patch(`/api/tasks/${task.id}`,{opId:op(),expectedVersion:task.version,patch});expect(r.status).toBe(200);return r.data as TaskDto;};
  const open=async(title:string)=>(await api().get(`/api/projects/${pid}/table?state=open&limit=500`)).data.items.filter((t:TaskDto)=>t.title===title) as TaskDto[];
  const workspace=async(patch:Record<string,unknown>)=>{const me=(await api().get('/api/me')).data,w=me.workspaces.find((w:{id:string})=>w.id===ws);expect((await api().patch(`/api/workspaces/${ws}`,{opId:op(),expectedVersion:w.version,patch})).status).toBe(200);};
  beforeAll(async()=>{await resetDatabase();app=await makeApp();({cookie,workspaceId:ws}=await setupInstance(app));pid=(await api().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Routine'})).data.id;});

  it('creates exactly the requested additional tasks, including idempotent completion and undo',async()=>{
    let task=await create('Zwei weitere');task=await update(task,{repeat:{unit:'day',interval:1,basis:'due',remaining:2}});
    const body={opId:op(),expectedVersion:task.version,patch:{completed:true}};
    expect((await api().patch(`/api/tasks/${task.id}`,body)).status).toBe(200);expect((await api().patch(`/api/tasks/${task.id}`,body)).status).toBe(200);
    let [next]=await open(task.title);expect(await open(task.title)).toHaveLength(1);expect(next!.repeat?.remaining).toBe(1);
    await update(next!,{completed:true});const [last]=await open(task.title);expect(last!.repeat).toBeNull();expect(last!.dueDate).toBe('2028-01-05');
    await update(last!,{completed:true});expect(await open(task.title)).toHaveLength(0);
  });
  it('honors inclusive end dates and completes expired rules without creating successors',async()=>{
    let task=await create('Bis einschließlich');task=await update(task,{repeat:{unit:'day',interval:1,basis:'due',until:'2028-01-04'}});await update(task,{completed:true});
    const [last]=await open(task.title);expect(last!.dueDate).toBe('2028-01-04');const done=await update(last!,{completed:true});expect(done.repeatSpawned).toBe(false);expect(await open(task.title)).toHaveLength(0);
    let expired=await create('Schon beendet');expired=await update(expired,{repeat:{unit:'day',interval:1,basis:'due',until:'2020-01-01'}});expect((await update(expired,{completed:true})).completedAt).not.toBeNull();expect(await open(expired.title)).toHaveLength(0);
  });
  it('restores a limited series on undo without consuming or duplicating the remaining repetition',async()=>{
    let task=await create('Begrenzt rückgängig');task=await update(task,{repeat:{unit:'day',interval:1,basis:'due',remaining:1}});task=await update(task,{completed:true});
    expect((await open(task.title))[0]!.repeat).toBeNull();
    const undo=await api().post(`/api/tasks/${task.id}/reopen`,{opId:op(),expectedVersion:task.version});expect(undo.status).toBe(200);expect(undo.data.successor).toBe('removed');
    task=await update(undo.data.task,{completed:true});expect(await open(task.title)).toHaveLength(1);expect((await open(task.title))[0]!.repeat).toBeNull();
  });
  it('copies a shifted project with independent phase, end date and exceptions',async()=>{
    const other=(await api().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Eigenständiger Rhythmus'})).data.id;
    let task=(await api().post(`/api/projects/${other}/tasks`,{opId:op(),title:'Kopierte Monatsreihe',dueDate:'2028-01-31'})).data as TaskDto;
    task=await update(task,{repeat:{unit:'month',interval:1,basis:'due',until:'2028-12-31',exceptions:['2028-03-31']}});await update(task,{completed:true});
    const copied=await api().post(`/api/projects/${other}/duplicate`,{opId:op(),name:'Verschobene Kopie',shiftTo:'2028-03-01'});expect(copied.status).toBe(201);
    const rows=(await api().get(`/api/projects/${copied.data.id}/table?state=open`)).data.items as TaskDto[];
    const current=rows.find(t=>t.title===task.title)!;expect(current.dueDate).toBe('2028-03-01');expect(current.repeat).toMatchObject({until:'2029-01-01',exceptions:['2028-04-01']});expect(current.repeat?.cursor).toBeUndefined();
    await update(current,{completed:true});
    const next=(await api().get(`/api/projects/${copied.data.id}/table?state=open`)).data.items.find((t:TaskDto)=>t.title===task.title);expect(next.dueDate).toBe('2028-05-01');
    expect((await api().post(`/api/projects/${other}/duplicate`,{opId:op(),name:'Ungültige Verschiebung',shiftTo:'2999-12-31'})).status).toBe(422);
  });
  it('retains month-end phase across generations and resets it after a manually changed due date',async()=>{
    let task=await create('Monatsende','2028-01-31');task=await update(task,{repeat:{unit:'month',interval:1,basis:'due'}});await update(task,{completed:true});
    let [next]=await open(task.title);expect(next!.dueDate).toBe('2028-02-29');await update(next!,{completed:true});
    [next]=await open(task.title);expect(next!.dueDate).toBe('2028-03-31');next=await update(next!,{dueDate:'2028-03-23'});expect(next.repeat?.cursor).toBeUndefined();await update(next,{completed:true});
    expect((await open(task.title))[0]!.dueDate).toBe('2028-04-23');
  });
  it('keeps several weekdays inside active weeks of a two-week rhythm',async()=>{
    let task=await create('Zweiwochenrhythmus');task=await update(task,{repeat:{unit:'week',interval:2,basis:'due',weekdays:[1,4]}});await update(task,{completed:true});
    let [next]=await open(task.title);expect(next!.dueDate).toBe('2028-01-06');await update(next!,{completed:true});
    [next]=await open(task.title);expect(next!.dueDate).toBe('2028-01-17');
  });
  it('uses the workspace holiday region rather than a fixed national calendar',async()=>{
    await workspace({holidays:'DE-BW'});let task=await create('Arbeitstag BW','2027-01-05');task=await update(task,{repeat:{unit:'workday',interval:1,basis:'due'}});await update(task,{completed:true});expect((await open(task.title))[0]!.dueDate).toBe('2027-01-07');
    await workspace({holidays:'DE-HH'});task=await create('Arbeitstag HH','2027-01-05');task=await update(task,{repeat:{unit:'workday',interval:1,basis:'due'}});await update(task,{completed:true});expect((await open(task.title))[0]!.dueDate).toBe('2027-01-06');await workspace({holidays:'DE-BW'});
  });
  it('retains nominal dates through workday adjustment and skips excluded dates',async()=>{
    let task=await create('Verschoben und ausgenommen','2026-12-31');task=await update(task,{repeat:{unit:'month',interval:1,basis:'due',monthDays:[31],nonWorking:'next',exceptions:['2027-02-01'],remaining:2}});await update(task,{completed:true});
    let [next]=await open(task.title);expect(next!).toMatchObject({dueDate:'2027-03-01',repeat:{cursor:'2027-02-28',remaining:1}});await update(next!,{completed:true});
    [next]=await open(task.title);expect(next!).toMatchObject({dueDate:'2027-03-31',repeat:null});
  });
  it('uses the workspace time zone for completion-relative recurrence',async()=>{
    await workspace({timeZone:'Pacific/Kiritimati'});let task=await create('Datum der Arbeitsgruppe');task=await update(task,{repeat:{unit:'day',interval:1,basis:'done'}});await update(task,{completed:true});
    expect((await open(task.title))[0]!.dueDate).toBe(addDays(todayIn('Pacific/Kiritimati'),1));await workspace({timeZone:'Europe/Berlin'});
  });
  it('shifts an existing start date when the source task has no due date',async()=>{
    const today=todayIn('Europe/Berlin');let task=await create('Beginn ohne Fälligkeit');
    task=await update(task,{dueDate:null,startDate:addDays(today,-2),repeat:{unit:'week',interval:1,basis:'due'}});await update(task,{completed:true});
    expect((await open(task.title))[0]!).toMatchObject({dueDate:addDays(today,7),startDate:addDays(today,5)});
  });
  it('rejects contradictory, empty, duplicate or unbounded rule inputs without changing the task',async()=>{
    const task=await create('Ungültig'),base={unit:'month',interval:1,basis:'due'};
    for(const repeat of [{...base,remaining:0},{...base,remaining:10000},{...base,until:'2028-12-31',remaining:2},{...base,monthDays:[]},{...base,monthDays:[1,1]},{...base,monthDays:[32]},{...base,monthWeek:{weekday:3,occurrence:3},monthEnd:'last'},{...base,weekdays:[1]},{...base,exceptions:['2028-02-30']},{...base,unknown:true},{...base,anchor:'2028-02-01',cursor:'2028-01-01'}])expect((await api().patch(`/api/tasks/${task.id}`,{opId:op(),expectedVersion:task.version,patch:{repeat}})).status).toBe(400);
    expect((await api().get(`/api/tasks/${task.id}`)).data.repeat).toBeNull();
    expect((await api().patch(`/api/tasks/${task.id}`,{opId:op(),expectedVersion:task.version,patch:{repeat:{...base,unit:'year',months:[3,9],monthWeek:{weekday:3,occurrence:5}}}})).status).toBe(200);
  });
});
