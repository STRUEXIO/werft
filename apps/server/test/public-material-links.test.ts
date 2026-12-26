import { beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema as s } from '../src/platform/db/index.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Public material links',()=>{
 let app:Awaited<ReturnType<typeof makeApp>>,cookie:string,ws:string,pid:string,owner:string;
 const member=()=>client(app,cookie);
 const scope={view:true,download:true,upload:false};
 const pub=(path:string,pass?:string)=>Promise.resolve(app.request(path,{headers:pass?{'x-share-pass':pass}:{}}));
 const root=async(name='Shared')=>(await member().post(`/api/projects/${pid}/folders`,{opId:op(),name})).data;
 const link=async(kind:string,id:string,materialScope=scope,extra={})=>{
  const r=await member().post(`/api/projects/${pid}/shares`,{opId:op(),kind,targetId:id,materialScope,...extra});expect(r.status).toBe(201);
  return {...r.data,path:'/api'+new URL(r.data.url).pathname};
 };
 const upload=async(path:string,name:string,body='content',headers:Record<string,string>={},operation=op())=>{
  const r=await app.request(path+(path.includes('?')?'&':'?')+'opId='+operation,{method:'POST',headers:{origin:'http://localhost:3999','x-werft-upload':'1','x-file-name':encodeURIComponent(name),'content-type':'text/plain',...headers},body});
  return {status:r.status,data:await r.json()};
 };
 const internal=async(folder:string,name:string,body='secret bytes')=>{const r=await upload(`/api/projects/${pid}/files?folder=${folder}`,name,body,{cookie});expect(r.status).toBe(201);return r.data.file;};
 beforeAll(async()=>{
  await resetDatabase();app=await makeApp();({cookie,workspaceId:ws}=await setupInstance(app));owner=(await member().get('/api/me')).data.user.id;
  pid=(await member().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Material rights'})).data.id;
  const p=(await member().get(`/api/projects/${pid}`)).data;
  expect((await member().patch(`/api/projects/${pid}`,{opId:op(),expectedVersion:p.version,patch:{tools:['files']}})).status).toBe(200);
 });
 it('bounds lists, breadcrumbs, bytes and ZIP to the current shared subtree',async()=>{
  const f=await root(),outside=await root('Outside'),child=(await member().post(`/api/projects/${pid}/folders`,{opId:op(),name:'Child',parentId:f.id})).data;
  const file=await internal(child.id,'Inside.txt'),hidden=await internal(outside.id,'Outside.txt');
  const l=await link('folder',f.id);
  const top=await (await pub(l.path+'/material')).json();expect(top.folders).toEqual([{id:child.id,name:'Child'}]);expect(top.path).toEqual([{id:f.id,name:f.name}]);
  const nested=await(await pub(l.path+'/material?folder='+child.id)).json();expect(nested.files[0].name).toBe('Inside.txt');expect(nested.path.map((x:{id:string})=>x.id)).toEqual([f.id,child.id]);
  expect((await pub(l.path+'/material?folder='+outside.id)).status).toBe(404);
  expect((await pub(l.path+'/material/files/'+hidden.id+'?inline=1')).status).toBe(404);
  expect((await pub(l.path+'/material/files/'+file.id+'?inline=1')).status).toBe(200);
  const zip=await pub(l.path+'/material.zip');expect(zip.status).toBe(200);
  const {unzipSync}=await import('fflate');expect(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer())))).toEqual(['Shared/Child/Inside.txt']);
  const current=(await member().get('/api/files/'+file.id)).data;
  expect((await member().patch('/api/files/'+file.id,{opId:op(),expectedVersion:current.version,patch:{folderId:outside.id}})).status).toBe(200);
  expect((await pub(l.path+'/material/files/'+file.id+'?inline=1')).status).toBe(404);
  await db.update(s.folder).set({parentId:outside.id}).where(eq(s.folder.id,child.id));
  expect((await pub(l.path+'/material?folder='+child.id)).status).toBe(404);
 });
 it('enforces download and upload independently, including old download and derived preview paths',async()=>{
  const f=await root(),file=await internal(f.id,'View.txt');const l=await link('file',file.id,{view:true,download:false,upload:false});
  expect((await pub(l.path+'/material/files/'+file.id+'?inline=1')).status).toBe(200);
  expect((await pub(l.path+'/download')).status).toBe(404);expect((await pub(l.path+'/material/files/'+file.id)).status).toBe(404);
  const page=await(await pub(l.path+'/material')).json();expect(page.files[0].downloadUrl).toBeNull();
  expect((await upload(l.path+'/material/uploads','x.txt')).status).toBe(404);
  expect((await member().patch('/api/shares/'+l.id,{opId:op(),patch:{materialScope:scope}})).status).toBe(422);
  expect((await member().patch('/api/shares/'+l.id,{opId:op(),expectedVersion:l.version,patch:{materialScope:scope}})).status).toBe(200);
  expect((await pub(l.path+'/download')).status).toBe(200);
 });
 it('keeps a pinned file link on its chosen version and can switch back to current',async()=>{
  const folder=await root('Versions'),file=await internal(folder.id,'History.txt','first version');
  const first=(await member().get(`/api/files/${file.id}/versions`)).data.items[0].id;
  const fixed=await link('file',file.id,scope,{fileVersionId:first});
  expect(fixed.fileVersionId).toBe(first);
  const uploadVersion=await upload(`/api/files/${file.id}/versions`,'History.txt','second version',{cookie});
  expect(uploadVersion.status).toBe(201);
  expect(await (await pub(fixed.path+'/download')).text()).toBe('first version');
  expect(await (await pub(fixed.path+'/material/files/'+file.id+'?inline=1')).text()).toBe('first version');
  const page=await(await pub(fixed.path+'/material')).json();
  expect(page.files[0].size).toBe('first version'.length);
  const switched=await member().patch(`/api/shares/${fixed.id}`,{opId:op(),expectedVersion:fixed.version,patch:{fileVersionId:null}});
  expect(switched.status).toBe(200);
  expect(switched.data.fileVersionId).toBeNull();
  expect(await (await pub(fixed.path+'/download')).text()).toBe('second version');
  const other=await internal(folder.id,'Other.txt');
  expect((await member().post(`/api/projects/${pid}/shares`,{opId:op(),kind:'file',targetId:other.id,materialScope:scope,fileVersionId:first})).status).toBe(404);
 });
 it('drop-off reveals no existing material, never overwrites, and retries do not duplicate uploads',async()=>{
  const f=await root('Drop'),child=(await member().post(`/api/projects/${pid}/folders`,{opId:op(),name:'Hidden child',parentId:f.id})).data;
  const original=await internal(f.id,'Same.txt'),l=await link('folder',f.id,{view:false,download:false,upload:true});
  for(const path of ['/material','/material?folder='+child.id,'/material/files/'+original.id,'/material/files/'+original.id+'?inline=1','/material/files/'+original.id+'/preview','/material/files/'+original.id+'/preview.pdf','/material.zip','/download'])expect((await pub(l.path+path)).status,path).toBe(404);
  expect((await upload(l.path+'/material/uploads?folder='+child.id,'secret.txt')).status).toBe(404);
  const operation=op();const results=await Promise.all([upload(l.path+'/material/uploads','Same.txt','guest bytes',{},operation),upload(l.path+'/material/uploads','Same.txt','other bytes')]);
  expect(results.map(r=>r.status)).toEqual([201,201]);expect(results[0].data).toEqual({received:true});
  expect((await upload(l.path+'/material/uploads','Same.txt','guest bytes',{},operation)).data).toEqual({received:true});
  const rows=await db.select().from(s.file).where(and(eq(s.file.projectId,pid),eq(s.file.folderId,f.id)));expect(rows).toHaveLength(3);
  expect(rows.filter(r=>r.id!==original.id).every(r=>r.createdBy===null)).toBe(true);
  expect(await db.select().from(s.fileVersion).where(eq(s.fileVersion.fileId,original.id))).toHaveLength(1);
  const [event]=await db.select().from(s.event).where(and(eq(s.event.type,'file.changed'),sql`${s.event.meta}->>'excerpt' = 'Über Freigabelink hochgeladen'`)).limit(1);expect(event?.actorId).toBeNull();
 });
 it('checks password changes, expiry and revocation on every route',async()=>{
  const f=await root(),file=await internal(f.id,'Protected.txt'),l=await link('folder',f.id,scope,{password:'secret-pass'});
  expect((await pub(l.path+'/material')).status).toBe(401);
  const unlocked=await client(app).post(l.path+'/unlock',{password:'secret-pass'});expect(unlocked.status).toBe(200);const pass=unlocked.data.pass;
  expect((await pub(l.path+'/material',pass)).status).toBe(200);
  expect((await member().patch('/api/shares/'+l.id,{opId:op(),expectedVersion:l.version,patch:{password:'new-pass'}})).status).toBe(200);
  expect((await pub(l.path+'/material/files/'+file.id+'?inline=1',pass)).status).toBe(401);
  await db.update(s.shareLink).set({expiresOn:'2020-01-01'}).where(eq(s.shareLink.id,l.id));expect((await pub(l.path)).status).toBe(404);
  const fresh=await link('folder',f.id);expect((await member().del('/api/shares/'+fresh.id,{opId:op()})).status).toBe(200);expect((await pub(fresh.path+'/material')).status).toBe(404);
 });
 it('blocks private/team areas, disabled tools and workspace suspension of the upload owner',async()=>{
  const f=await root(),l=await link('folder',f.id,{view:true,download:false,upload:true});
  await db.update(s.workspaceMember).set({suspended:true}).where(and(eq(s.workspaceMember.workspaceId,ws),eq(s.workspaceMember.userId,owner)));
  try{expect((await upload(l.path+'/material/uploads','blocked.txt')).status).toBe(404);}finally{await db.update(s.workspaceMember).set({suspended:false}).where(and(eq(s.workspaceMember.workspaceId,ws),eq(s.workspaceMember.userId,owner)));}
  await db.update(s.projectMember).set({role:'member',guestAccess:'view'}).where(and(eq(s.projectMember.projectId,pid),eq(s.projectMember.userId,owner)));
  try{expect((await upload(l.path+'/material/uploads','blocked.txt')).status).toBe(404);}finally{await db.update(s.projectMember).set({role:'lead',guestAccess:null}).where(and(eq(s.projectMember.projectId,pid),eq(s.projectMember.userId,owner)));}
  const area=(await member().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Private',private:true})).data;
  await db.update(s.folder).set({areaId:area.id}).where(eq(s.folder.id,f.id));expect((await pub(l.path+'/material')).status).toBe(404);
  expect((await member().post(`/api/projects/${pid}/shares`,{opId:op(),kind:'folder',targetId:f.id,materialScope:scope})).status).toBe(422);
 });
 it('pages folders and files together at the exact 100-folder boundary',async()=>{
  const f=await root('Pages');await db.insert(s.folder).values(Array.from({length:100},(_,i)=>({workspaceId:ws,projectId:pid,parentId:f.id,name:'Folder '+String(i).padStart(3,'0')})));
  await internal(f.id,'Last.txt');const l=await link('folder',f.id);
  const first=await(await pub(l.path+'/material')).json();expect(first.folders).toHaveLength(100);expect(first.files).toHaveLength(0);expect(first.next).toBe(100);
  const second=await(await pub(l.path+'/material?offset=100')).json();expect(second.files.map((f:{name:string})=>f.name)).toEqual(['Last.txt']);expect(second.next).toBeNull();
 });
 it('rechecks tool, project and workspace shutdown and cross-project IDs',async()=>{
  const f=await root('Lifecycle'),l=await link('folder',f.id,{view:true,download:true,upload:true});
  const other=(await member().post(`/api/workspaces/${ws}/projects`,{opId:op(),name:'Other project'})).data;
  const foreign=(await member().post(`/api/projects/${other.id}/folders`,{opId:op(),name:'Foreign'})).data;
  expect((await pub(l.path+'/material?folder='+foreign.id)).status).toBe(404);
  const p=(await db.select().from(s.project).where(eq(s.project.id,pid)))[0]!;
  for(const settings of [{...p.settings,tools:[]},{...p.settings,externalLock:{by:owner,at:new Date().toISOString(),reason:'Test'}}]){
    await db.update(s.project).set({settings}).where(eq(s.project.id,pid));
    expect((await pub(l.path+'/material')).status).toBe(404);
    expect((await upload(l.path+'/material/uploads','denied.txt')).status).toBe(404);
    await db.update(s.project).set({settings:p.settings}).where(eq(s.project.id,pid));
  }
  await db.update(s.project).set({archivedAt:new Date()}).where(eq(s.project.id,pid));expect((await pub(l.path)).status).toBe(404);await db.update(s.project).set({archivedAt:null}).where(eq(s.project.id,pid));
  await db.update(s.workspace).set({archivedAt:new Date()}).where(eq(s.workspace.id,ws));expect((await pub(l.path+'/material.zip')).status).toBe(404);await db.update(s.workspace).set({archivedAt:null}).where(eq(s.workspace.id,ws));
  expect((await pub(l.path+'/material')).status).toBe(200);
  const overview=(await member().get('/api/external-access')).data.items.find((i:{id:string})=>i.id==='link:'+l.id);
  expect(overview.targetId).toBe(f.id);expect(overview.limits).toContain('Neue Dateien hochladen');
 });
 it('does not expose private target names or IDs through the central overview to another lead',async()=>{
  const f=await root('Hidden private target'),l=await link('folder',f.id);
  const [existing]=await db.select().from(s.area).where(and(eq(s.area.projectId,pid),eq(s.area.ownerId,owner),eq(s.area.visibility,'private')));
  const areaId=existing?.id??(await member().post(`/api/projects/${pid}/areas`,{opId:op(),name:'Personal',private:true})).data.id;
  expect(typeof areaId).toBe('string');await db.update(s.folder).set({areaId}).where(eq(s.folder.id,f.id));
  const ben=await inviteNewUser(app,cookie,ws,'material-lead@werft.test');
  await db.insert(s.projectMember).values({workspaceId:ws,projectId:pid,userId:ben.id,role:'lead'});
  const result=await client(app,ben.cookie).get('/api/external-access');expect(result.status).toBe(200);
  const row=result.data.items.find((i:{id:string})=>i.id==='link:'+l.id);
  expect(row.targetId).toBeNull();expect(row.targetTitle).toBeNull();expect(JSON.stringify(row)).not.toContain('Hidden private target');
  expect((await pub(l.path+'/material')).status).toBe(404);
 });
});
