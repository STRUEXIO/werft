import { execFile } from 'node:child_process';
import { documentLimit } from './documentText.js';

type Outcome = 'ocr' | 'ocr_empty' | 'ocr_limit' | 'ocr_failed' | 'ocr_unavailable';
export const scanEnabled = () => process.env.WERFT_PDF_OCR === 'on';

// Only the rasterizer receives the PDF. Never give Tesseract an arbitrary file or a path list.
export async function scanPdf(bytes: Buffer): Promise<{ status: Outcome; body: string | null }> {
  if (bytes.length > documentLimit) return { status: 'ocr_limit', body: null };
  const deadline = performance.now() + 12000;
  let failure: Outcome = 'ocr_failed';
  function run(command: string, args: string[], input: Buffer, maxBuffer: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) { failure = 'ocr_limit'; reject(); return; }
      const child = execFile('prlimit', ['--as=536870912', '--cpu=6', '--', 'nice', '-n', '10', command, ...args], {
        encoding: 'buffer', timeout: remaining, killSignal: 'SIGKILL', maxBuffer,
        env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
          TESSDATA_PREFIX: process.env.TESSDATA_PREFIX, OMP_THREAD_LIMIT: '1', LC_ALL: 'C' },
      }, (error, output, stderr) => {
        if (error || /Failed loading language/.test(stderr.toString())) {
          if (!error || error.code === 'ENOENT' || error.code === 127 || /failed to execute|Failed loading language/.test(stderr.toString())) failure = 'ocr_unavailable';
          else if (error.killed || error.signal || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') failure = 'ocr_limit';
          reject();
        } else resolve(output);
      });
      child.stdin?.on('error', () => {}).end(input);
    });
  }
  try {
    const info = await run('pdfinfo', ['-'], bytes, 65536);
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info.toString())?.[1]);
    if (!pages) return { status: 'ocr_failed', body: null };
    const texts = [];
    for (let i = 1; i <= Math.min(3, pages); i++) {
      const image = await run('pdftoppm', ['-gray', '-scale-to', '1800', '-f', String(i), '-l', String(i), '-'], bytes, 4 * 1024 * 1024);
      if (image.toString('ascii', 0, 3) !== 'P5\n') return { status: 'ocr_failed', body: null };
      const text = await run('tesseract', ['stdin', 'stdout', '-l', 'deu+eng'], image, 128 * 1024);
      texts.push(text.toString().replaceAll('\0', '').replace(/\s+/g, ' ').trim());
    }
    const body = texts.join('\f');
    return body.trim() ? { status: 'ocr', body } : { status: 'ocr_empty', body: null };
  } catch {
    return { status: failure, body: null };
  }
}
