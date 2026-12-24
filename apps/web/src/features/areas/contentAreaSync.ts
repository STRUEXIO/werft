import type {FileDto,FolderDto,PageDto} from '@werft/contracts';
import {keys,queryClient} from '../../platform/queries.js';
import {upsertFile,upsertFolder,upsertPage} from '../../platform/realtime.js';
import {outbox} from '../../platform/sync.js';
import {toast} from '../../platform/toast.js';
import {t} from '../../i18n/index.js';

// Register recovery at startup without pulling the lazy move dialog and undo construction into it.
for(const kind of ['page','folder','file'] as const)outbox.register(`contentArea.${kind}`,{
  done:(entry,result)=>{
    if(kind==='page')upsertPage(entry.projectId,result as PageDto);
    else if(kind==='folder')upsertFolder(entry.projectId,result as FolderDto);
    else upsertFile(entry.projectId,result as FileDto);
    void queryClient.invalidateQueries({queryKey:keys.project(entry.projectId)});
  },
  fail:(entry,error)=>{
    void queryClient.invalidateQueries({queryKey:keys.project(entry.projectId)});
    toast(error instanceof Error?error.message:t('error.generic'),{kind:'error'});
  },
});
