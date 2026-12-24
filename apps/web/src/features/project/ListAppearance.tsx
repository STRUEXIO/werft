import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { TaskListDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { SymbolPicker } from '../../ui/SymbolPicker.js';
import { Button } from '../../ui/ui.js';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { StatusBadge } from './StatusBadge.js';
import { listName } from './structureActions.js';
export default function ListAppearance({list,onDone}: {list:TaskListDto;onDone?:()=>void}) {
 const [icon,setIcon]=useState(list.icon??null), [color,setColor]=useState(list.color??null);
 return <form className="space-y-4" onSubmit={e=>{e.preventDefault();const opId=newOpId();const patch={icon,color};void outbox.enqueue({opId,kind:'list.update',projectId:list.projectId,method:'PATCH',url:`/api/lists/${list.id}`,body:{opId,expectedVersion:list.version,patch},overlay:{type:'listPatch',listId:list.id,fields:patch}}).catch(()=>{});onDone?.();}}>
 <p className="text-sm text-zinc-500">{t('listAppearance.shared')}</p>
 <label className="flex min-h-11 items-center gap-3 text-sm">{t('areas.color')}<input type="color" aria-label={t('areas.color')} value={color??'#64748b'} onChange={e=>setColor(e.target.value)} className="h-11 w-14"/><Button type="button" variant="ghost" onClick={()=>setColor(null)}>{t('listAppearance.reset')}</Button></label>
 <SymbolPicker value={icon} onChange={setIcon}/>
 <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-700"><StatusBadge status={{name:listName(list),color,icon}} header colorMode="both"/></div>
 <p className="text-sm text-zinc-500">{t('listAppearance.hint')}</p><Button type="submit">{t('common.save')}</Button>
 </form>;
}
