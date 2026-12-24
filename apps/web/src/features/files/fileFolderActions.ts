import type { FolderContentDto, FolderDto, FolderMoveResult } from '@werft/contracts';
import type { OutboxEntry } from '../../platform/outbox.js';
import { newOpId } from '../../platform/api.js';
import { queryClient, keys } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { offerUndo } from '../../platform/undo.js';
import { toast } from '../../platform/toast.js';
import { t } from '../../i18n/index.js';

import {moveSourceArea,moveSourceFolder,type FolderMoveContent} from './folderDrop.js';

/** An offline destination may not have its own query yet; retain the known folder tree. */
export function folderMoveFallback(projectId:string,folderId:string|null,pending:OutboxEntry[]):FolderContentDto|undefined {
  if(!pending.some(entry=>entry.kind.startsWith('folderMove.')))return;
  const cached=queryClient.getQueriesData<FolderContentDto>({queryKey:[...keys.project(projectId),'files']}).map(([,data])=>data).find(data=>data && (!folderId || data.folders.some(folder=>folder.id===folderId)));
  return cached?{...cached,files:cached.files.filter(file=>file.folderId===folderId)}:undefined;
}

export function moveIntoFolder(content:FolderMoveContent,target:FolderDto|null,folders:FolderDto[]) {
  const {kind,item,projectId}=content,sourceFolder=moveSourceFolder(content),sourceArea=moveSourceArea(content);
  const folderId=target?.id??null,areaId=target?target.areaId:kind==='folder'?sourceArea:null;
  if(sourceFolder===folderId && sourceArea===areaId)return;
  const originalParent=folders.find(f=>f.id===sourceFolder);
  if(sourceFolder && !originalParent){toast(t('contentArea.changed'),{kind:'error'});return;}
  const opId=newOpId(),url=`/api/${kind==='file'?'files':'folders'}/${item.id}/folder-move`;
  const body={opId,expectedVersion:item.version,sourceFolderId:sourceFolder,sourceAreaId:sourceArea,folderId,targetVersion:target?.version??null,targetAreaId:areaId};
  const overlay=content.kind==='file'?{type:'filePatch' as const,fileId:item.id,file:content.item,fields:{folderId}}:{type:'folderPatch' as const,folderId:item.id,fields:{parentId:folderId,areaId}};
  const done=outbox.enqueue<FolderMoveResult>({opId,kind:`folderMove.${kind}`,projectId,method:'POST',url,body,overlay});
  offerUndo(t('files.moved',{name:item.name,folder:target?.name??t('files.rootFolder')}),[{opId,done,revert:async()=>{
    const result=await done;
    const inverse={opId:newOpId(),expectedVersion:result.version,sourceFolderId:result.folderId,sourceAreaId:result.areaId,folderId:sourceFolder,targetVersion:originalParent?.version??null,targetAreaId:sourceArea};
    await outbox.enqueue({opId:inverse.opId,kind:`folderMove.${kind}`,projectId,method:'POST',url,body:inverse});
    return null;
  }}]);
  void done.catch(()=>{});
}
