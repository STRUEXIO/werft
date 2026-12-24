import { lazy, Suspense, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Download, FileText, Folder, RefreshCw } from 'lucide-react';
import type { PublicShareDto, SharedMaterialFile, SharedMaterialPage } from '@werft/contracts';
import { formatBytes } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { newOpId } from '../../platform/api.js';
import { Button, Notice } from '../../ui/ui.js';
import { CardSwitch, hueOf, type ViewMode } from '../../ui/ViewSwitch.js';
import { FileDrop } from '../../ui/FileDrop.js';
const Media = lazy(()=>import('./SharedTaskMedia.js'));
const Thumbnail = lazy(()=>import('./MaterialThumbnail.js'));

type UploadItem = { id: string; file: File; folder: string | null; state: 'queued'|'sending'|'done'|'error'; message?: string };
export default function SharedMaterial({ token, pass, info, onRefresh }: { token: string; pass: string; info: NonNullable<PublicShareDto['material']>; onRefresh: () => void }) {
  const [folder, setFolder] = useState<string|null>(null), [mode,setMode]=useState<ViewMode>('karten');
  const [selected,setSelected]=useState<SharedMaterialFile|null>(null),[uploads,setUploads]=useState<UploadItem[]>([]);
  const headers: Record<string,string> = pass ? {'x-share-pass':pass} : {};
  const base=`/api/s/${encodeURIComponent(token)}`;
  const query=useInfiniteQuery({queryKey:['public-material',token,pass,folder],gcTime:0,staleTime:0,enabled:info.scope.view,
    initialPageParam:0,getNextPageParam:(last:SharedMaterialPage)=>last.next??undefined,
    queryFn:async({pageParam,signal})=>{const args=new URLSearchParams({offset:String(pageParam),...(folder?{folder}: {})});const r=await fetch(`${base}/material?${args}`,{headers,signal,cache:'no-store'});if(!r.ok)throw Error(String(r.status));return r.json() as Promise<SharedMaterialPage>}});
  const page=query.data?.pages[0],pages=query.data?.pages??[];
  const refresh=()=>{setSelected(null);void query.refetch();onRefresh();};
  const go=(id:string)=>{setSelected(null);setFolder(id);};
  const update=(id:string,patch:Partial<UploadItem>)=>setUploads(rows=>rows.map(row=>row.id===id?{...row,...patch}:row));
  async function send(item:UploadItem){
    update(item.id,{state:'sending',message:undefined});
    try{
      const args=new URLSearchParams({opId:item.id,...(item.folder?{folder:item.folder}:{})});
      const r=await fetch(`${base}/material/uploads?${args}`,{method:'POST',headers:{...headers,'x-werft-upload':'1','x-file-name':encodeURIComponent(item.file.name),'content-type':item.file.type||'application/octet-stream'},body:item.file});
      if(!r.ok){const body=await r.json().catch(()=>null);throw Error(body?.message??t('error.generic'));}
      update(item.id,{state:'done'});if(info.scope.view)void query.refetch();
    }catch(error){update(item.id,{state:'error',message:error instanceof Error?error.message:t('error.generic')});}
  }
  const choose=(files:File[])=>{
    const items=files.map(file=>({id:newOpId(),file,folder:info.scope.view?folder:null,state:file.size>info.maxUploadBytes?'error':'queued',...(file.size>info.maxUploadBytes?{message:t('material.tooLarge',{size:formatBytes(info.maxUploadBytes)})}:{})} as UploadItem));
    setUploads(rows=>[...rows,...items]);
    // Keep operation IDs and selected bytes in memory for explicit retries; never persist public-link credentials.
    void(async()=>{for(const item of items)if(item.state==='queued')await send(item);})();
  };
  const zip=`${base}/material.zip${pass?'?p='+encodeURIComponent(pass):''}`;
  return <section className="space-y-4" data-shared-material="">
    {!info.scope.view && <Notice>{t('material.dropHint')}</Notice>}
    {info.scope.view && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex min-w-0 flex-wrap gap-1" aria-label={t('files.path')}>{page?.path.map((p,i)=><Button key={p.id} variant="ghost" onClick={()=>go(p.id)} aria-current={i===page.path.length-1?'page':undefined} className="max-w-full break-words">{i>0?'› ':''}{p.name}</Button>)}</nav>
        <div className="flex flex-wrap items-center gap-2"><CardSwitch mode={mode} onChange={setMode}/><Button variant="ghost" onClick={refresh} aria-label={t('material.refresh')}><RefreshCw className="size-4"/></Button>{info.folder&&info.scope.download&&<a href={zip} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm dark:border-zinc-700"><Download className="size-4"/>{t('material.downloadFolder')}</a>}</div>
      </div>
      {query.isPending&&<p role="status">{t('common.loading')}</p>}
      {query.isError?<Notice kind="error">{t('material.unavailable')} <Button variant="ghost" onClick={refresh}>{t('common.retry')}</Button></Notice>:<>
        <div className="space-y-3" data-public-layout={mode}>
        {!!pages.flatMap(p=>p.folders).length&&<ul className={mode==='karten'?'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3':'space-y-2'} aria-label={t('files.folders')}>
          {pages.flatMap(p=>p.folders).map(f=><li key={f.id}><button type="button" className="flex min-h-14 w-full items-center gap-3 rounded-xl border p-4 text-left" style={{background:`hsl(${hueOf(f.name)} 70% 50% / 0.08)`,borderColor:`hsl(${hueOf(f.name)} 50% 50% / 0.25)`}} onClick={()=>go(f.id)}><Folder className="size-6 shrink-0 text-[var(--color-accent-text)]"/><span className="min-w-0 break-words font-medium">{f.name}</span></button></li>)}
        </ul>}
        <ul className={mode==='karten'?'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3':'space-y-2'} aria-label={t('files.content')}>
          {pages.flatMap(p=>p.files).map(f=><li key={f.id} className={`flex min-w-0 gap-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900 ${mode==='karten'?'flex-col':'items-center'}`}><button type="button" className={`flex min-h-11 min-w-0 flex-1 gap-3 text-left ${mode==='karten'?'w-full flex-col':'items-center'}`} onClick={()=>setSelected(f)} aria-label={t('material.open',{name:f.name})}>{mode==='karten'?<Suspense fallback={<FileText className="size-6 text-zinc-500"/>}><Thumbnail file={f}/></Suspense>:<FileText className="size-6 shrink-0 text-zinc-500"/>}<span className="min-w-0"><span className="block break-words font-medium">{f.name}</span><span className="text-xs text-zinc-500">{formatBytes(f.size)}</span></span></button>{f.downloadUrl&&<a href={f.downloadUrl} className="grid size-11 shrink-0 place-items-center self-end rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('material.downloadFile',{name:f.name})}><Download className="size-4"/></a>}</li>)}
        </ul>
        </div>
        {!query.isPending&&pages.every(p=>!p.folders.length&&!p.files.length)&&<p className="p-4 text-sm text-zinc-500">{t('files.emptyFolder')}</p>}
        {query.hasNextPage&&<Button busy={query.isFetchingNextPage} onClick={()=>void query.fetchNextPage()}>{t('material.more')}</Button>}
      </>}
    </>}
    {info.scope.upload&&<FileDrop label={t('material.upload')} hint={t('material.uploadLimit',{size:formatBytes(info.maxUploadBytes)})} multiple onFiles={choose}/>}
    {!!uploads.length&&<ul className="space-y-2" aria-live="polite">{uploads.map(u=><li key={u.id} className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-700"><span className="break-words font-medium">{u.file.name}</span><span className="ml-2">{t(u.state==='done'?'material.received':u.state==='sending'?'material.sending':u.state==='queued'?'files.uploadQueued':'error.generic')}</span>{u.message&&<p role="alert" className="break-words text-red-700 dark:text-red-400">{u.message}</p>}{u.state==='error'&&u.file.size<=info.maxUploadBytes&&<Button variant="ghost" onClick={()=>void send(u)}>{t('common.retry')}</Button>}</li>)}</ul>}
    {selected&&!query.isError&&<Suspense fallback={<p role="status">{t('common.loading')}</p>}><Media file={selected} onClose={()=>setSelected(null)}/></Suspense>}
  </section>;
}
