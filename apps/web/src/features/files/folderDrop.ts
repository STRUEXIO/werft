import type {FileDto,FolderDto} from '@werft/contracts';
export type FolderMoveContent = {kind:'file';projectId:string;item:FileDto;areaId:string|null} | {kind:'folder';projectId:string;item:FolderDto};
export const moveSourceArea = (content:FolderMoveContent) => content.kind==='file'?content.areaId:content.item.areaId;
export const moveSourceFolder = (content:FolderMoveContent) => content.kind==='file'?content.item.folderId:content.item.parentId;

export function validFolderTarget(content:FolderMoveContent,target:FolderDto|null,folders:FolderDto[]):boolean {
  if(content.item.version<1 || content.item.id.startsWith('tmp-') || (target && target.version<1))return false;
  if(moveSourceFolder(content)===(target?.id??null))return false;
  if(content.kind==='file')return !content.item.deletedAt;
  const byId=new Map(folders.map(f=>[f.id,f]));
  const visited=new Set<string>();
  for(let id=target?.id??null;id;id=byId.get(id)?.parentId??null){
    if(id===content.item.id || visited.has(id))return false;
    visited.add(id);
  }
  return true;
}
