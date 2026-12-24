import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Status- und Bereichssymbole', () => {
  let api: ReturnType<typeof client>, foreign: ReturnType<typeof client>, pid: string, sid: string;
  beforeAll(async () => {
    await resetDatabase(); const app = await makeApp(); const admin = await setupInstance(app);
    api = client(app, admin.cookie);
    foreign = client(app, (await inviteNewUser(app, admin.cookie, admin.workspaceId, 'symbols-outside@werft.test')).cookie);
    pid = (await api.post(`/api/workspaces/${admin.workspaceId}/projects`, {opId:op(), name:'Symbole'})).data.id;
    sid = (await api.get(`/api/projects/${pid}/snapshot`)).data.statuses[0].id;
  });
  it('speichert Statusgestaltung versioniert und weist fremde oder beliebige Symbole ab', async () => {
    const patch = {opId:op(),expectedVersion:1,patch:{icon:'crown',color:'#2563eb'}};
    expect((await foreign.patch(`/api/statuses/${sid}`,patch)).status).toBe(404);
    const saved = await api.patch(`/api/statuses/${sid}`,patch);
    expect(saved.status).toBe(200); expect(saved.data).toMatchObject({icon:'crown',color:'#2563eb',version:2});
    expect((await api.patch(`/api/statuses/${sid}`,{...patch,opId:op()})).status).toBe(409);
    expect((await api.patch(`/api/statuses/${sid}`,{opId:op(),expectedVersion:2,patch:{icon:'<svg onload=alert(1)>'}})).status).toBe(400);
    expect((await api.patch(`/api/statuses/${sid}`,{opId:op(),expectedVersion:2,patch:{name:'Start'}})).data.icon).toBe('crown');
  });
  it('liefert Bereichssymbole im Snapshot, erhält sie beim Umbenennen und entfernt sie ausdrücklich', async () => {
    const area = (await api.post(`/api/projects/${pid}/areas`,{opId:op(),name:'Redaktion',icon:'pencil',color:'#9333ea'})).data;
    expect(area.icon).toBe('pencil');
    expect((await foreign.patch(`/api/areas/${area.id}`,{opId:op(),expectedVersion:area.version,patch:{icon:null}})).status).toBe(404);
    const renamed = (await api.patch(`/api/areas/${area.id}`,{opId:op(),expectedVersion:area.version,patch:{name:'Text'}})).data;
    expect(renamed.icon).toBe('pencil');
    const snap = (await api.get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.areas.find((a:{id:string})=>a.id===area.id)).toMatchObject({icon:'pencil',color:'#9333ea'});
    expect((await api.patch(`/api/areas/${area.id}`,{opId:op(),expectedVersion:renamed.version,patch:{icon:null}})).data.icon).toBeNull();
  });
  it('speichert Listenfarbe, Symbol und optionale Flächen ohne schlichte Vorgaben zu ändern', async()=>{
    const list=(await api.get(`/api/projects/${pid}/snapshot`)).data.lists[0];
    const display={list:{density:'comfortable',wrap:false,props:[],heading:'both',rowColor:'status',tint:true},board:{mode:'normal',props:[],status:'icon',colorMode:'icon'}};
    const saved=await api.patch(`/api/lists/${list.id}`,{opId:op(),expectedVersion:list.version,patch:{icon:'book-open',color:'#0d9488',display}});
    expect(saved.status).toBe(200);expect(saved.data).toMatchObject({icon:'book-open',color:'#0d9488',display});
    const renamed=await api.patch(`/api/lists/${list.id}`,{opId:op(),expectedVersion:saved.data.version,patch:{name:'Konzeption'}});
    expect(renamed.data).toMatchObject({icon:'book-open',color:'#0d9488',display});
    expect((await foreign.patch(`/api/lists/${list.id}`,{opId:op(),expectedVersion:renamed.data.version,patch:{color:null}})).status).toBe(404);
  });

});
