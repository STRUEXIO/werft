import '../../i18n/deLazy.js';
import { mayShare,ShareDialog } from '../share/ShareDialog.js';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { useDndContext, useDroppable, type DragEndEvent } from '@dnd-kit/core';
import type { AreaDto, FolderDto, ProjectDto } from '@werft/contracts';
import { FolderInput, MoreHorizontal } from 'lucide-react';
import { ContentAreaDrag, type AreaContent } from '../areas/ContentAreaDrag.js';
import { ContentAreaMenuItem } from '../areas/ContentAreaMenuItem.js';
import { moveIntoFolder } from './fileFolderActions.js';
import { validFolderTarget,moveSourceArea,moveSourceFolder,type FolderMoveContent } from './folderDrop.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { TargetPicker } from '../../ui/TargetPicker.js';

type ContextValue={project:ProjectDto;folders:FolderDto[];areas:AreaDto[];enabled:boolean;request:(content:FolderMoveContent,target:FolderDto|null)=>void;pick:(content:FolderMoveContent,id:string|null)=>void};
const Context=createContext<ContextValue|null>(null);
export const useFolderMoves=()=>useContext(Context);

export function FileFolderDrag({children,folders,areas,enabled,project}:{project:ProjectDto;children:ReactNode;folders:FolderDto[];areas:AreaDto[];enabled:boolean}) {
  const [pending,setPending]=useState<{content:FolderMoveContent;target:FolderDto|null}|null>(null);
  const request=(content:FolderMoveContent,target:FolderDto|null)=>{
    if(!enabled || !validFolderTarget(content,target,folders))return;
    const targetArea=target?target.areaId:content.kind==='folder'?content.item.areaId:null;
    if(moveSourceArea(content)!==targetArea)setPending({content,target});
    else moveIntoFolder(content,target,folders);
  };
  const drop=(event:DragEndEvent)=>{
    const content=event.active.data.current?.areaContent as AreaContent|undefined;
    if(!content || !['file','folder'].includes(content.kind) || !event.over?.data.current?.fileFolderTarget)return;
    request(content as FolderMoveContent,event.over.data.current.folderTarget as FolderDto|null);
  };
  const fromPrivate=pending && areas.find(a=>a.id===moveSourceArea(pending.content))?.visibility==='private';
  const toPrivate=pending && areas.find(a=>a.id===pending.target?.areaId)?.visibility==='private';
  return <ContentAreaDrag local={enabled} onLocalDrop={drop}><Context.Provider value={{project,folders,areas,enabled,request,pick:(content,id)=>{if(id===null)request(content,null);else {const target=folders.find(f=>f.id===id);if(target)request(content,target);}}}}>
    {children}<FolderDropHint />
    {pending && <Sheet open onClose={()=>setPending(null)} title={t('files.moveFileTitle',{name:pending.content.item.name})}><div className="space-y-4" data-folder-move-confirm="">
      <p>{t('files.folderMoveConfirm',{name:pending.content.item.name,folder:pending.target?.name??t('files.rootFolder')})}</p>
      <p className="text-sm text-zinc-500" data-folder-move-target="">{areas.find(a=>a.id===pending.target?.areaId)?.name??t('areas.general')} › {pending.target?.name??t('files.rootFolder')}</p>
      <p className="text-sm text-zinc-500">{t('files.folderMoveKeep')}</p>
      <p className="rounded-lg border border-amber-300 p-3 text-sm">{t(fromPrivate!==toPrivate?(toPrivate?'areas.private.hideText':'areas.private.publishText'):'files.folderMoveScope',{name:pending.content.item.name,target:pending.target?.name??t('files.rootFolder')})}</p>
      <div className="flex gap-2"><Button variant="ghost" onClick={()=>setPending(null)}>{t('common.cancel')}</Button><Button variant="primary" data-folder-move-submit="" onClick={()=>{moveIntoFolder(pending.content,pending.target,folders);setPending(null);}}>{t('contentArea.move')}</Button></div>
    </div></Sheet>}
  </Context.Provider></ContentAreaDrag>;
}

function FolderDropHint(){
  const {active}=useDndContext(),context=useFolderMoves();
  return context?.enabled && ['file','folder'].includes(active?.data.current?.areaContent?.kind)?<p role="status" className="fixed bottom-3 left-1/2 z-50 max-w-sm -translate-x-1/2 rounded-xl bg-zinc-900 p-3 text-sm text-white shadow-lg" data-folder-drop-hint="">{t('files.folderDropHint')}</p>:null;
}
export function useFolderDrop(target:FolderDto|null){
  const instance=useId();
  const context=useFolderMoves(),{active}=useDndContext();
  const content=active?.data.current?.areaContent as FolderMoveContent|undefined;
  const valid=!!context?.enabled && !!content && ['file','folder'].includes(content.kind) && validFolderTarget(content,target,context.folders);
  const drop=useDroppable({id:`folder-drop:${target?.id??'root'}:${instance}`,disabled:!valid,data:{fileFolderTarget:true,folderTarget:target}});
  return {...drop,valid,className:drop.isOver&&valid?'ring-2 ring-[var(--color-accent)] bg-[var(--color-accent)]/15':''};
}
export function FolderDropFrame({folder,children,inline=false}:{folder:FolderDto|null;children:ReactNode;inline?:boolean}){
  const drop=useFolderDrop(folder),Tag=inline?'span':'div';
  return <Tag ref={drop.setNodeRef} className={`rounded-lg ${drop.className}`} data-folder-drop-target={folder?.id??'root'} data-folder-drop-valid={drop.valid||undefined} data-folder-drop-over={drop.isOver&&drop.valid||undefined}>{children}</Tag>;
}

/** The grid offers the same folder picker as rows, including a keyboard alternative to dragging. */
export function FileFolderMenu({content}:{content:FolderMoveContent}){
  const context=useFolderMoves();const [moving,setMoving]=useState(false),[sharing,setSharing]=useState(false);
  if(!context || content.item.version<1 || (!context.enabled&&!mayShare(context.project)))return null;
  const options=[{id:'root',label:t('files.rootFolder'),current:moveSourceFolder(content)===null},...context.folders.filter(f=>validFolderTarget(content,f,context.folders)).map(f=>{
    const path:string[]=[],seen=new Set<string>();
    for(let id=f.parentId;id&&!seen.has(id);){seen.add(id);const parent=context.folders.find(x=>x.id===id);if(!parent)break;path.unshift(parent.name);id=parent.parentId;}
    return {id:f.id,label:f.name,hint:[context.areas.find(a=>a.id===f.areaId)?.name??t('areas.general'),...path].join(' › ')};
  })];
  return <><span className="absolute bottom-2 right-2"><Menu label={t(content.kind==='folder'?'files.folderMenu':'files.fileMenu',{name:content.item.name})} trigger={<MoreHorizontal className="size-5" aria-hidden />}>{()=> <>{mayShare(context.project)&&<MenuItem onSelect={()=>setTimeout(()=>setSharing(true),0)}>{t('share.menu')}</MenuItem>}{context.enabled&&<><MenuItem onSelect={()=>setTimeout(()=>setMoving(true),0)}><FolderInput className="size-4" aria-hidden />{t('menu.moveTo')}</MenuItem><ContentAreaMenuItem content={content} /></>}</>}</Menu></span>{moving && <TargetPicker title={t('files.moveFileTitle',{name:content.item.name})} options={options} onClose={()=>setMoving(false)} onPick={id=>context.pick(content,id==='root'?null:id)} />}{sharing&&<ShareDialog open onClose={()=>setSharing(false)} project={context.project} kind={content.kind} targetId={content.item.id} title={content.item.name}/>}</>;
}
