import {createRequire} from 'node:module';
import {mkdir,readFile} from 'node:fs/promises';
const sharp=createRequire(new URL('../apps/server/package.json',import.meta.url))('sharp');
const dir='apps/web/public/project-photos/v1';
await mkdir(dir+'/thumbs',{recursive:true});
const catalog=await readFile('packages/contracts/src/projectPhotos.ts','utf8');
for(const [,id] of catalog.matchAll(/\['(\d+-[a-z0-9-]+)',/g)){
 const n=parseInt(id), h=n*137%360;
 const waves=Array.from({length:6},(_,i)=>{
 const y=180+i*92,k=Math.sin(n+i*.4)*310;
 return `<path fill="hsl(${(h+i*8)%360},48%,${61-i*7}%)" d="M0 ${y} Q360 ${y+k} 720 ${y} T1440 ${y}V840H0Z"/>`;
 }).join('');
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="840"><rect width="100%" height="100%" fill="hsl(${h},55%,82%)"/><circle cx="${230+n*213%980}" cy="180" r="95" fill="#fff5ce"/>${waves}</svg>`;
 for(const [sub,w] of [['',1440],['thumbs/',360]])await sharp(Buffer.from(svg)).resize(w).jpeg({quality:86}).toFile(dir+'/'+sub+id+'.jpg');
}
