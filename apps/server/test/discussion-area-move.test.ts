import {db} from '../src/platform/db/index.js';
import {requireEntity} from '../src/modules/projects/policy.js';
import {insertPost,recordDecision,setResult} from '../src/modules/talk/service.js';
import {insertJournalComment} from '../src/modules/journal/comments.js';
import {randomUUID} from 'node:crypto';
import {beforeAll,expect,it} from 'vitest';
import {client,cookieFrom,dbDescribe,inviteNewUser,makeApp,op,resetDatabase,setupInstance} from './helpers.js';

dbDescribe('Topic and journal area moves',()=>{
 let app:Awaited<ReturnType<typeof makeApp>>,cookie:string,pid:string,ws:string,source:string,target:string,mine:string,otherMine:string,ownerId:string;
 let other:{cookie:string;id:string};
 const api=()=>client(app,cookie), asOther=()=>client(app,other.cookie);
 const topic=async(extra={},as=api())=>{const r=await as.post(`/api/projects/${pid}/topics`,{opId:op(),id:randomUUID(),title:'Room discussion',body:'Original topic',areaId:source,...extra});expect(r.status).toBe(201);return r.data;};
 const journal=async(extra={},as=api())=>{const r=await as.post(`/api/projects/${pid}/journal`,{opId:op(),id:randomUUID(),title:'Workshop note',kind:'meeting',occurredOn:'2026-12-03',body:'Original entry',bodyDoc:null,attachmentIds:[],areaId:source,internal:true,...extra});expect(r.status).toBe(201);return r.data;};
 const input=(x:any,extra={})=>({opId:op(),expectedVersion:x.version,sourceAreaId:x.areaId,areaId:target,...extra});
 const getTopic=async(id:string)=>(await api().get(`/api/topics/${id}`)).data;
 const getJournal=async(id:string)=>(await api().get(`/api/journal/${id}`)).data;
 const move=(kind:string,x:any,extra={},as=api())=>as.post(`/api/${kind}/${x.id}/area-move`,input(x,extra));
 const upload=async()=>{const r=await app.request(`/api/projects/${pid}/talk-attachments?opId=${op()}`,{method:'POST',headers:{cookie,origin:'http://localhost:3999','x-werft-upload':'1','x-file-name':'Workshop.png','content-type':'image/png'},body:'fixture-image'});expect(r.status).toBe(201);return(await r.json() as any).id;};
 const profile=async(access:string)=>{const m=(await api().get(`/api/projects/${pid}/snapshot`)).data.members.find((m:any)=>m.userId===other.id);expect((await api().patch(`/api/projects/${pid}/members/${other.id}`,{opId:op(),expectedVersion:m.version,patch:{profile:{access,onlyAssigned:false,ownCreated:false,material:true,intake:'all'}}})).status).toBe(200);};
 beforeAll(async()=>{
  await resetDatabase();app=await makeApp();const setup=await setupInstance(app);cookie=setup.cookie;ws=setup.workspaceId;ownerId=(await api().get('/api/me')).data.user.id;
  const p=(await api().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Coordination'})).data;pid=p.id;
  expect((await api().patch(`/api/projects/${pid}`,{opId:op(),expectedVersion:p.version,patch:{tools:['talk','journal','docs']}})).status).toBe(200);
  other=await inviteNewUser(app,cookie,ws,'discussion-other@werft.test');await api().post(`/api/projects/${pid}/members`,{opId:op(),userId:other.id});
  source=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Preparation'})).data.id;target=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Delivery'})).data.id;
  mine=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Mine',private:true})).data.id;otherMine=(await asOther().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Other mine',private:true})).data.id;
 });
 it('retains topic replies, attachments, decisions, results, timestamps and identity through move, replay and undo',async()=>{
  const file=await upload(),t=await topic({attachmentIds:[file]});
  const post=await api().post(`/api/topics/${t.id}/posts`,{opId:op(),id:randomUUID(),body:'Reply retained'});expect(post.status).toBe(201);
  expect((await api().post(`/api/topics/${t.id}/decisions`,{opId:op(),id:randomUUID(),text:'Keep the plan'})).status).toBe(201);
  expect((await api().put(`/api/topics/${t.id}/result`,{opId:op(),text:'Agreed result'})).status).toBe(200);
  const before=await getTopic(t.id),body=input(before.topic);
  const moved=await api().post(`/api/topics/${t.id}/area-move`,body);expect(moved.status).toBe(200);expect(moved.data).toEqual({items:[{id:t.id,areaId:target,version:before.topic.version+1}]});
  expect((await api().post(`/api/topics/${t.id}/area-move`,body)).data).toEqual(moved.data);
  const after=await getTopic(t.id);expect(after.posts).toEqual(before.posts);expect(after.decisions).toEqual(before.decisions);expect(after.results).toEqual(before.results);
  expect({...after.topic,areaId:before.topic.areaId,version:before.topic.version}).toEqual(before.topic);
  expect((await move('topics',after.topic,{areaId:source})).status).toBe(200);
  expect((await getTopic(t.id)).topic.attachments[0].id).toBe(file);
 });
 it('retains journal date, internal state, comments, attachment, source link and archive state',async()=>{
  const file=await upload(),task=(await api().post(`/api/projects/${pid}/tasks`,{opId:op(),title:'Original source'})).data;
  const j=await journal({attachmentIds:[file],source:{kind:'task',id:task.id}});
  expect((await api().post(`/api/journal/${j.id}/comments`,{opId:op(),id:randomUUID(),body:'Comment retained'})).status).toBe(201);
  const archived=await api().patch(`/api/journal/${j.id}`,{opId:op(),expectedVersion:j.version,archived:true});expect(archived.status).toBe(200);
  const before=await getJournal(j.id),comments=(await api().get(`/api/journal/${j.id}/comments`)).data;
  const r=await move('journal',before);expect(r.status).toBe(200);const after=await getJournal(j.id);
  expect({...after,areaId:before.areaId,version:before.version,updatedAt:before.updatedAt}).toEqual(before);
  expect((await api().get(`/api/journal/${j.id}/comments`)).data).toEqual(comments);

  expect((await move('journal',after,{areaId:source})).status).toBe(200);
  const restored=await getJournal(j.id);expect((await api().patch(`/api/journal/${j.id}`,{opId:op(),expectedVersion:restored.version,archived:false})).status).toBe(200);
  expect((await api().get(`/api/projects/${pid}/links?kind=task&id=${task.id}`)).data.items.some((x:any)=>x.kind==='journal'&&x.id===j.id)).toBe(true);
 });
 it('blocks private moves with replies or comments from another person, including legacy routes',async()=>{
  const t=await topic(),j=await journal();
  await asOther().post(`/api/topics/${t.id}/posts`,{opId:op(),id:randomUUID(),body:'Other contribution'});
  await asOther().post(`/api/journal/${j.id}/comments`,{opId:op(),id:randomUUID(),body:'Other comment'});
  expect((await move('topics',(await getTopic(t.id)).topic,{areaId:mine})).status).toBe(422);
  expect((await api().put(`/api/topics/${t.id}/area`,{opId:op(),areaId:mine})).status).toBe(422);
  expect((await move('journal',j,{areaId:mine})).status).toBe(422);
  expect((await api().patch(`/api/journal/${j.id}`,{opId:op(),expectedVersion:j.version,areaId:mine})).status).toBe(422);
  expect((await getJournal(j.id)).areaId).toBe(source);expect((await getTopic(t.id)).topic.areaId).toBe(source);
 });
 it('also prevents hiding decisions or results written by another person',async()=>{
  for(const kind of ['decision','result']){
   const t=await topic({},asOther());
   if(kind==='decision')await api().post(`/api/topics/${t.id}/decisions`,{opId:op(),id:randomUUID(),text:'Owner decision'});
   else await api().put(`/api/topics/${t.id}/result`,{opId:op(),text:'Owner result'});
   const current=(await getTopic(t.id)).topic;
   expect((await move('topics',current,{areaId:otherMine},asOther())).status).toBe(422);
  }
 });
 it('allows private moves of own content and removes other viewers from detail, lists, files, comments and replay',async()=>{
  for(const kind of ['topics','journal']){
   const file=await upload(),x=kind==='topics'?await topic({attachmentIds:[file]}):await journal({attachmentIds:[file]});
   const body=input(x,{areaId:mine});expect((await api().post(`/api/${kind}/${x.id}/area-move`,body)).status).toBe(200);
   expect((await asOther().get(`/api/${kind}/${x.id}`)).status).toBe(404);
   expect(JSON.stringify((await asOther().get(`/api/projects/${pid}/${kind}`)).data)).not.toContain(x.id);
   expect((await app.request(`/api/talk-attachments/${file}`,{headers:{cookie:other.cookie}})).status).toBe(404);
   expect((await asOther().post(`/api/${kind}/${x.id}/area-move`,body)).status).toBe(404);
   if(kind==='journal')expect((await asOther().get(`/api/journal/${x.id}/comments`)).status).toBe(404);
   const own=kind==='topics'?(await getTopic(x.id)).topic:await getJournal(x.id);expect((await move(kind,own,{areaId:source})).status).toBe(200);
  }
 });
 it('enforces journal authorship before replay and does not grant leads access to another private area',async()=>{
  const j=await journal();expect((await move('journal',j,{},asOther())).status).toBe(403);
  const foreign=await journal({},asOther());expect((await move('journal',foreign)).status).toBe(200);
  expect((await move('journal',await getJournal(foreign.id),{areaId:mine})).status).toBe(422);
  const hidden=await journal({areaId:otherMine},asOther());expect((await api().get(`/api/journal/${hidden.id}`)).status).toBe(404);expect((await move('journal',hidden)).status).toBe(404);
 });
 it('checks both versions and source areas, rejecting simultaneous moves without overwriting',async()=>{
  for(const kind of ['topics','journal']){
   const x=kind==='topics'?await topic():await journal();
   expect((await move(kind,{...x,version:999})).status).toBe(409);
   expect((await move(kind,x,{sourceAreaId:null})).status).toBe(422);
   const results=await Promise.all([move(kind,x),move(kind,x)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
  }
 });
 it('rejects inaccessible and foreign destinations without changing content',async()=>{
  for(const kind of ['topics','journal']){
   const x=kind==='topics'?await topic():await journal();
   expect([404,422]).toContain((await move(kind,x,{areaId:otherMine})).status);
   expect([404,422]).toContain((await move(kind,x,{areaId:randomUUID()})).status);
   expect((kind==='topics'?(await getTopic(x.id)).topic:await getJournal(x.id)).areaId).toBe(source);
  }
 });
 it('permits edit profiles and rejects replay after a downgrade, plus view/comment/execute profiles',async()=>{
  await profile('edit');const t=await topic({},asOther()),j=await journal({},asOther());
  const bodies=[input(t),input(j)];
  expect((await asOther().post(`/api/topics/${t.id}/area-move`,bodies[0])).status).toBe(200);
  expect((await asOther().post(`/api/journal/${j.id}/area-move`,bodies[1])).status).toBe(200);
  for(const access of ['view','comment','execute']){await profile(access);expect((await asOther().post(`/api/topics/${t.id}/area-move`,bodies[0])).status).toBe(403);expect((await asOther().post(`/api/journal/${j.id}/area-move`,bodies[1])).status).toBe(403);}
  await profile('edit');
 });
 it('hides a moved private journal entry from an existing public link and restores it after undo',async()=>{
  const j=await journal({internal:false,title:'Shareable coordination note'});
  const shared=await api().post(`/api/projects/${pid}/shares`,{opId:op(),kind:'journal',targetId:pid});expect(shared.status).toBe(201);
  const path='/api'+new URL(shared.data.url).pathname+'/journal';
  const visible=async()=>{const r=await client(app).get(path);expect(r.status).toBe(200);return JSON.stringify(r.data).includes(j.title);};
  expect(await visible()).toBe(true);expect((await move('journal',j,{areaId:mine})).status).toBe(200);expect(await visible()).toBe(false);
  expect((await move('journal',await getJournal(j.id),{areaId:source})).status).toBe(200);expect(await visible()).toBe(true);
 });
 it('rechecks stale writer contexts under the parent lock after a private move',async()=>{
  const t=await topic(),j=await journal(),actor=(await asOther().get('/api/me')).data.user;
  const before=await requireEntity(actor,'topic',t.id);const stale={actor,workspaceId:ws,projectId:pid,role:before.role,access:before.access};
  expect((await move('topics',t,{areaId:mine})).status).toBe(200);expect((await move('journal',j,{areaId:mine})).status).toBe(200);
  await expect(db.transaction(tx=>insertPost(tx,stale,op(),t.id,{id:randomUUID(),body:'Late answer'}))).rejects.toMatchObject({status:404});
  await expect(recordDecision(stale,t.id,{opId:op(),id:randomUUID(),text:'Late decision'})).rejects.toMatchObject({status:404});
  await expect(setResult(stale,t.id,{opId:op(),text:'Late result'})).rejects.toMatchObject({status:404});
  await expect(db.transaction(tx=>insertJournalComment(tx,stale,op(),j.id,{id:randomUUID(),body:'Late comment'}))).rejects.toMatchObject({status:404});
 });
 it('rejects edit guests on both tools',async()=>{
  const invitation=await api().post(`/api/projects/${pid}/guests`,{opId:op(),email:'discussion-guest@extern.test',access:'edit',wholeProject:true,areaIds:[]});
  const accepted=await client(app).post('/api/invitations/'+invitation.data.acceptUrl.split('/').pop()+'/accept',{name:'Guest',password:'geheim-1234'});const guest=client(app,cookieFrom(accepted.res));
  const t=await topic(),j=await journal();expect((await move('topics',t,{},guest)).status).toBe(403);expect((await move('journal',j,{},guest)).status).toBe(403);
 });
});
