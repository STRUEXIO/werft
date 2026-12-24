import {execFileSync} from 'node:child_process';
import {copyFileSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';

// Never package the whole working directory. Reject directories, symlinks,
// traversal and local configuration even when listed by mistake.
const files=readFileSync('SOURCE.txt','utf8').trimEnd().split(/\r?\n/);
if (new Set(files).size!==files.length || !files.includes('SOURCE.txt')) {
  throw new Error('Invalid source manifest');
}
for (const file of files) {
  const parts=file.split('/');
  if (parts.some(p=>!p || p==='.' || p==='..' || p.includes('\\') ||
      ['.git','.github','.forgejo','node_modules','dist','secrets'].includes(p) ||
      (p.startsWith('.env') && file!=='.env.example')) ||
      realpathSync(file)!==resolve(file) || !lstatSync(file).isFile()) {
    throw new Error('Unsafe source path: '+file);
  }
}
execFileSync('tar',['-czf',process.argv[2]||'apps/web/public/werft-source.tar.gz','--',...files],{env:{...process.env,COPYFILE_DISABLE:'1'}});
copyFileSync('LICENSE','apps/web/public/werft-license.txt');
copyFileSync('THIRD_PARTY_NOTICES.txt','apps/web/public/werft-notices.txt');
