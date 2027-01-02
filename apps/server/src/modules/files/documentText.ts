import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const documentLimit = 8 * 1024 * 1024;
const worker = ['../workers/document.mjs', '../../../workers/document.mjs']
  .map(path => fileURLToPath(new URL(path, import.meta.url))).find(path => existsSync(path));

type Result = { sheetNames?: string[]; body: string | null; status: 'ready' | 'empty' | 'encrypted' | 'failed' | 'limit' | 'unavailable' };

export async function documentText(bytes: Buffer, format: 'pdf' | 'docx' | 'xlsx' | 'pptx'): Promise<Result> {
  if (bytes.length > documentLimit) return { body: null, status: 'limit' };
  const pdf = format === 'pdf';
  if (!pdf && !worker) return { body: null, status: 'unavailable' };
  if (!pdf && bytes.length >= 4 && bytes.readUInt32BE(0) === 0xd0cf11e0) return { body: null, status: 'encrypted' };
  if (pdf && !bytes.subarray(0, 1024).includes('%PDF-')) return { body: null, status: 'failed' };
  const args = pdf
    ? ['--as=268435456', '--cpu=5', '--', process.env.WERFT_PDFTOTEXT_BIN ?? 'pdftotext', '-enc', 'UTF-8', '-l', '80', '-', '-']
    : ['--max-old-space-size=96', worker!, format];
  return new Promise(resolve => {
    const child = execFile(pdf ? 'prlimit' : process.execPath, args, {
      timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024,
      env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, LC_ALL: 'C' },
    }, (error, output, stderr) => {
      if (error) {
        const status = error.code === 'ENOENT' || (pdf && /failed to execute/.test(stderr)) ? 'unavailable'
          : (!pdf && error.code === 3) || error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'limit'
          : /password|encrypted/i.test(stderr) ? 'encrypted' : 'failed';
        resolve({ body: null, status });
        return;
      }
      if (format === 'xlsx') {
        try {
          const clean = (s: string) => s.replaceAll('\0', '').replace(/\s+/g, ' ').trim();
          const sheets: [string, string][] = JSON.parse(output);
          const body = sheets.map(([, cells]) => clean(cells)).join('\f');
          resolve(body.trim() ? { body, sheetNames: sheets.map(([name]) => clean(name)), status: 'ready' }
            : { body: null, status: 'empty' });
        } catch {
          resolve({ body: null, status: 'failed' });
        }
        return;
      }
      const body = output.replaceAll('\0', '').split('\f').map(page => page.replace(/\s+/g, ' ').trim()).join('\f');
      resolve(body.trim() ? { body, status: 'ready' } : { body: null, status: 'empty' });
    });
    child.stdin?.on('error', () => {}).end(bytes);
  });
}
