import {randomUUID} from 'node:crypto';
import {beforeAll,expect,it} from 'vitest';
import {client,cookieFrom,dbDescribe,inviteNewUser,makeApp,op,resetDatabase,setupInstance} from './helpers.js';

dbDescribe('Direct file and folder moves',()=>{
 let app:Awaited<ReturnType<typeof makeApp>>,cookie:string,pid:string,ws:string,a:string,b:string,mine:string,otherMine:string;
 let other:{cookie:string;id:string};
 const api=()=>client(app,cookie),asOther=()=>client(app,other.cookie);
 const folder=async(name:string,parentId:string|null=null,areaId:string|null=a,as=api())=>{const r=await as.post(`/api/projects/${pid}/folders`,{opId:op(),name,parentId,areaId});expect(r.status).toBe(201);return r.data;};
 const text=async(name:string,folderId:string|null,as=api())=>{const r=await as.post(`/api/projects/${pid}/files/text`,{opId:op(),name,folderId,content:'Original content'});expect(r.status).toBe(201);return r.data.file;};
 const folders=async()=>(await api().get(`/api/projects/${pid}/files`)).data.folders as any[];
 const get=async(id:string)=>(await api().get(`/api/files/${id}`)).data;
 const body=(kind:string,x:any,target:any,sourceArea=a,extra={})=>({opId:op(),expectedVersion:x.version,sourceFolderId:kind==='files'?x.folderId:x.parentId,sourceAreaId:sourceArea,folderId:target?.id??null,targetVersion:target?.version??null,targetAreaId:target?target.areaId:kind==='files'?null:sourceArea,...extra});
 const move=(kind:string,x:any,target:any,sourceArea=a,extra={},as=api())=>as.post(`/api/${kind}/${x.id}/folder-move`,body(kind,x,target,sourceArea,extra));
 const profile=async(access:string)=>{const m=(await api().get(`/api/projects/${pid}/snapshot`)).data.members.find((x:any)=>x.userId===other.id);expect((await api().patch(`/api/projects/${pid}/members/${other.id}`,{opId:op(),expectedVersion:m.version,patch:{profile:{access,onlyAssigned:false,ownCreated:false,material:true,intake:'all'}}})).status).toBe(200);};
 beforeAll(async()=>{
  await resetDatabase();app=await makeApp();const setup=await setupInstance(app);cookie=setup.cookie;ws=setup.workspaceId;
  pid=(await api().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Folder movement'})).data.id;
  a=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Preparation'})).data.id;b=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Delivery'})).data.id;
  mine=(await api().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Mine',private:true})).data.id;
  other=await inviteNewUser(app,cookie,ws,'folder-other@werft.test');await api().post(`/api/projects/${pid}/members`,{opId:op(),userId:other.id});
  otherMine=(await asOther().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Other mine',private:true})).data.id;
 });
 it('moves a file once, preserves versions/content/comments/links and restores its original folder',async()=>{
  const from=await folder('File source'),target=await folder('File destination');let f=await text('Plan.txt',from.id);
  const next=await api().put(`/api/files/${f.id}/text`,{opId:op(),expectedVersion:f.version,content:'Second content'});expect(next.status).toBe(201);f=next.data.file;
  const c=await api().post(`/api/files/${f.id}/comments`,{opId:op(),id:randomUUID(),body:'Keep this comment'});expect(c.status).toBe(201);
  const task=(await api().post(`/api/projects/${pid}/tasks`,{opId:op(),title:'Linked task'})).data;expect((await api().put(`/api/files/${f.id}/links`,{opId:op(),taskId:task.id,on:true})).status).toBe(200);
  f=await get(f.id);const before=await get(f.id),versions=(await api().get(`/api/files/${f.id}/versions`)).data,comments=(await api().get(`/api/files/${f.id}/comments`)).data;
  const input=body('files',f,target),r=await api().post(`/api/files/${f.id}/folder-move`,input);expect(r.status).toBe(200);
  expect(r.data).toEqual({id:f.id,version:f.version+1,folderId:target.id,areaId:a});expect((await api().post(`/api/files/${f.id}/folder-move`,input)).data).toEqual(r.data);
  const after=await get(f.id);expect({...after,folderId:before.folderId,version:before.version,updatedAt:before.updatedAt}).toEqual(before);
  expect((await api().get(`/api/files/${f.id}/versions`)).data).toEqual(versions);expect((await api().get(`/api/files/${f.id}/comments`)).data).toEqual(comments);
  expect((await api().get(`/api/files/${f.id}/text`)).data.content).toBe('Second content');expect((await move('files',after,from)).status).toBe(200);expect((await get(f.id)).folderId).toBe(from.id);
 });
 it('moves an entire folder tree across areas and undo restores its root area',async()=>{
  const root=await folder('Tree'),child=await folder('Child',root.id),leaf=await folder('Leaf',child.id),f=await text('Leaf.txt',leaf.id),target=await folder('Other area',null,b);
  const r=await move('folders',root,target);expect(r.status).toBe(200);
  let all=await folders();expect(all.find(x=>x.id===root.id)).toMatchObject({parentId:target.id,areaId:b});expect(all.filter(x=>[child.id,leaf.id].includes(x.id)).every(x=>x.areaId===b)).toBe(true);expect((await get(f.id)).folderId).toBe(leaf.id);
  const current=all.find(x=>x.id===root.id);expect((await move('folders',current,null,b,{targetAreaId:a})).status).toBe(200);
  all=await folders();expect(all.find(x=>x.id===root.id)).toMatchObject({parentId:null,areaId:a});expect(all.filter(x=>[child.id,leaf.id].includes(x.id)).every(x=>x.areaId===a)).toBe(true);
 });
 it('rejects self and descendant destinations without changing the tree',async()=>{
  const root=await folder('Cycle root'),child=await folder('Cycle child',root.id);
  expect((await move('folders',root,root)).status).toBe(422);expect((await move('folders',root,child)).status).toBe(422);
  expect((await folders()).find(x=>x.id===root.id).parentId).toBe(null);
 });
 it('rejects duplicate file and folder names without replacement or merging',async()=>{
  const from=await folder('Name source'),target=await folder('Name destination');const f=await text('Same.txt',from.id),existing=await text('same.TXT',target.id);
  expect((await move('files',f,target)).status).toBe(422);expect((await get(existing.id)).versionCount).toBe(1);expect((await get(f.id)).folderId).toBe(from.id);
  const one=await folder('Duplicate',from.id),two=await folder('DUPLICATE',target.id);expect((await move('folders',one,target)).status).toBe(422);
  const all=await folders();expect(all.find(x=>x.id===one.id).parentId).toBe(from.id);expect(all.find(x=>x.id===two.id).parentId).toBe(target.id);
 });
 it('checks source and destination snapshots, rejecting stale target renames and vanished folders',async()=>{
  const from=await folder('Snapshot source'),target=await folder('Snapshot target'),f=await text('Snapshot.txt',from.id);
  expect((await move('files',f,target,a,{expectedVersion:999})).status).toBe(409);expect((await move('files',f,target,a,{sourceFolderId:null})).status).toBe(422);
  expect((await api().patch(`/api/folders/${target.id}`,{opId:op(),expectedVersion:target.version,patch:{name:'Renamed target'}})).status).toBe(200);
  expect((await move('files',f,target)).status).toBe(422);expect((await move('files',f,{id:randomUUID(),version:1,areaId:a})).status).toBe(404);
  expect((await get(f.id)).folderId).toBe(from.id);
 });
 it('serializes competing moves and opposing folder moves without cycles',async()=>{
  const from=await folder('Concurrent source'),target=await folder('Concurrent target'),f=await text('Concurrent.txt',from.id);
  const results=await Promise.all([move('files',f,target),move('files',f,target)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
  const one=await folder('Opposing A'),two=await folder('Opposing B');const opposed=await Promise.all([move('folders',one,two),move('folders',two,one)]);expect(opposed.map(r=>r.status).sort()).toEqual([200,422]);
 });
 it('does not undo over a new file version or a changed original parent',async()=>{
  const from=await folder('Undo source'),target=await folder('Undo target'),f=await text('Undo.txt',from.id);
  const r=await move('files',f,target);expect(r.status).toBe(200);let current=await get(f.id);
  expect((await api().put(`/api/files/${f.id}/text`,{opId:op(),expectedVersion:current.version,content:'New work'})).status).toBe(201);
  expect((await move('files',{...current,version:r.data.version},from)).status).toBe(409);expect((await get(f.id)).folderId).toBe(target.id);
  current=await get(f.id);expect((await api().patch(`/api/folders/${from.id}`,{opId:op(),expectedVersion:from.version,patch:{name:'Changed original'}})).status).toBe(200);expect((await move('files',current,from)).status).toBe(422);
 });
 it('moves own files privately, denies other readers and replay after their access is lost',async()=>{
  const source=await folder('Privacy source'),target=await folder('Private files',null,mine),f=await text('Personal.txt',source.id);
  const input=body('files',f,target);expect((await asOther().post(`/api/files/${f.id}/folder-move`,input)).status).toBe(404);
  expect((await api().post(`/api/files/${f.id}/folder-move`,input)).status).toBe(200);expect((await asOther().get(`/api/files/${f.id}`)).status).toBe(404);
  expect((await asOther().post(`/api/files/${f.id}/folder-move`,input)).status).toBe(404);
  expect((await move('files',await get(f.id),source,mine)).status).toBe(200);
 });
 it('does not hide other creators, uploads or comments inside a private folder',async()=>{
  const source=await folder('Contributors'),target=await folder('Private contributors',null,mine);
  const foreign=await text('Other creator.txt',source.id,asOther());expect((await move('files',foreign,target)).status).toBe(422);
  const version=await text('Other version.txt',source.id);expect((await asOther().put(`/api/files/${version.id}/text`,{opId:op(),expectedVersion:version.version,content:'Another uploader'})).status).toBe(201);expect((await move('files',await get(version.id),target)).status).toBe(422);
  const commented=await text('Other comment.txt',source.id);await asOther().post(`/api/files/${commented.id}/comments`,{opId:op(),id:randomUUID(),body:'Other contribution'});expect((await move('files',await get(commented.id),target)).status).toBe(422);
  const root=await folder('Mixed tree');await folder('Foreign child',root.id,a,asOther());expect((await move('folders',root,target)).status).toBe(422);
 });
 it('enforces access before replay for edit profiles, read-only profiles and guests',async()=>{
  const source=await folder('Role source'),target=await folder('Role destination'),f=await text('Role.txt',source.id);
  await profile('edit');const input=body('files',f,target);expect((await asOther().post(`/api/files/${f.id}/folder-move`,input)).status).toBe(200);
  for(const access of ['view','comment','execute']){await profile(access);expect((await asOther().post(`/api/files/${f.id}/folder-move`,input)).status).toBe(403);expect((await move('folders',source,target,a,{},asOther())).status).toBe(403);}
  await profile('edit');
  const invitation=await api().post(`/api/projects/${pid}/guests`,{opId:op(),email:'folder-guest@extern.test',access:'edit',wholeProject:true,areaIds:[]});const accepted=await client(app).post('/api/invitations/'+invitation.data.acceptUrl.split('/').pop()+'/accept',{name:'Guest',password:'geheim-1234'});const guest=client(app,cookieFrom(accepted.res));
  expect((await move('files',await get(f.id),source,a,{},guest)).status).toBe(403);expect((await move('folders',source,target,a,{},guest)).status).toBe(403);
 });
 it('rejects destinations in another project and another person’s private area',async()=>{
  const source=await folder('Foreign source'),f=await text('Foreign.txt',source.id);
  const p=(await api().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Different project'})).data;const outside=(await api().post(`/api/projects/${p.id}/folders`,{opId:op(),name:'Outside'})).data;
  const secret=await folder('Other private',null,otherMine,asOther());for(const target of [outside,secret]){expect((await move('files',f,target)).status).toBe(404);expect((await move('folders',source,target)).status).toBe(404);}
 });
 it('keeps acknowledgement metadata free of linked task IDs, including on replay',async()=>{
  const source=await folder('Metadata source'),target=await folder('Metadata target'),f=await text('Metadata.txt',source.id);
  const list=(await api().post(`/api/projects/${pid}/lists`,{opId:op(),name:'Private tasks',areaId:mine})).data;const task=(await api().post(`/api/projects/${pid}/tasks`,{opId:op(),title:'Hidden task',listId:list.id})).data;
  expect((await api().put(`/api/files/${f.id}/links`,{opId:op(),taskId:task.id,on:true})).status).toBe(200);const current=await get(f.id),input=body('files',current,target);
  const moved=await api().post(`/api/files/${f.id}/folder-move`,input);expect(moved.status).toBe(200);expect(Object.keys(moved.data).sort()).toEqual(['areaId','folderId','id','version']);expect(JSON.stringify(moved.data)).not.toContain(task.id);
  expect((await api().post(`/api/files/${f.id}/folder-move`,input)).data).toEqual(moved.data);
 });
});
