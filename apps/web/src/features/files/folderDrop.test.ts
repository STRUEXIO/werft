import {describe,expect,it} from 'vitest';
import type {FileDto,FolderDto} from '@werft/contracts';
import {validFolderTarget} from './folderDrop.js';

const folder=(id:string,parentId:string|null=null):FolderDto=>({id,parentId,name:id,areaId:null,version:1});
describe('folder drop affordances',()=>{
  it('excludes self, descendants and the existing parent, but allows siblings and the root',()=>{
    const parent=folder('parent'),source=folder('source','parent'),child=folder('child','source'),other=folder('other');
    const all=[parent,source,child,other],content={kind:'folder' as const,projectId:'p',item:source};
    expect(validFolderTarget(content,source,all)).toBe(false);
    expect(validFolderTarget(content,child,all)).toBe(false);
    expect(validFolderTarget(content,parent,all)).toBe(false);
    expect(validFolderTarget(content,other,all)).toBe(true);
    expect(validFolderTarget(content,null,all)).toBe(true);
  });
  it('does not offer deleted files, unconfirmed rows or an unconfirmed destination',()=>{
    const target=folder('target'),file={id:'f',version:1,folderId:null,deletedAt:null} as FileDto;
    const content={kind:'file' as const,projectId:'p',item:file,areaId:null};
    expect(validFolderTarget(content,target,[target])).toBe(true);
    expect(validFolderTarget(content,null,[target])).toBe(false);
    expect(validFolderTarget({...content,item:{...file,deletedAt:'2026-12-03'}},target,[target])).toBe(false);
    expect(validFolderTarget({...content,item:{...file,version:0}},target,[target])).toBe(false);
    expect(validFolderTarget(content,{...target,version:0},[target])).toBe(false);
  });
  it('terminates safely when handed a malformed cyclic target tree',()=>{
    const source=folder('source'),a=folder('a','b'),b=folder('b','a');
    expect(validFolderTarget({kind:'folder',projectId:'p',item:source},a,[source,a,b])).toBe(false);
  });
});
