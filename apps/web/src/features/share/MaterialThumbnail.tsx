import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { File, FileImage, FileText, Film, Music } from 'lucide-react';
import type { SharedMaterialFile } from '@werft/contracts';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { thumbnail, TEXT_MAX, THUMB_MAX, type ThumbnailKind } from '../files/thumbnail.js';

/** Use the same bounded decoder/thumbnail queue as the internal file cards, through checked public URLs. */
export default function MaterialThumbnail({file}:{file:SharedMaterialFile}) {
  const box=useRef<HTMLSpanElement>(null),[near,setNear]=useState(false);
  useEffect(()=>{const observer=new IntersectionObserver(([entry])=>setNear(!!entry?.isIntersecting),{rootMargin:'160px'});if(box.current)observer.observe(box.current);return()=>observer.disconnect();},[]);
  const image=(INLINE_IMAGE_TYPES as readonly string[]).includes(file.mime),office=/\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(file.name);
  const kind:ThumbnailKind|null=image?'image':file.mime==='application/pdf'?'pdf':file.mime==='image/svg+xml'?'svg':file.mime.startsWith('video/')?'video':/^(text\/|application\/(json|xml|csv))/.test(file.mime)?'text':null;
  const src=file.previewUrl+(image?'&size=320':'');
  const q=useQuery({queryKey:['public-material-thumb',src],queryFn:({signal})=>thumbnail(src,kind!,signal),enabled:near&&!!kind&&!office&&(image||file.size<=(kind==='text'?TEXT_MAX:THUMB_MAX)),gcTime:0,staleTime:0,retry:false});
  const Icon=file.mime.startsWith('audio/')?Music:file.mime.startsWith('video/')?Film:file.mime.startsWith('image/')?FileImage:kind==='pdf'||kind==='text'||office?FileText:File;
  return <span ref={box} className="relative grid h-36 w-full overflow-hidden place-items-center rounded-lg bg-zinc-50 dark:bg-zinc-800" aria-hidden="true">{q.data&&'image'in q.data?<img src={q.data.image} alt="" className="size-full object-contain"/>:q.data&&'text'in q.data?<span className="absolute inset-0 whitespace-pre-wrap break-words p-3 font-mono text-[10px] text-zinc-700 dark:text-zinc-200">{q.data.text}</span>:<Icon className="size-12 text-zinc-400"/>}</span>;
}
