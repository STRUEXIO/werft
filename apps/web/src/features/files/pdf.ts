/**
 * PDF preview (package P11) – loaded only when a PDF is opened (own package, own worker). pdf.js draws from the
 * bytes on Canvas; the browser never opens the PDF as its own document (sandbox rule for downloads).
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfDoc {
  pages: number;
  text(page: number): Promise<string>;
  render(page: number, canvas: HTMLCanvasElement, width: number, maxHeight?: number): Promise<void>;
  destroy(): void;
}

export async function openPdf(bytes: ArrayBuffer, signal?: AbortSignal): Promise<PdfDoc> {
  // No XFA forms (active content); pdf.js does not run PDF scripts via eval since version 5
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), enableXfa: false });
  const abort = () => void task.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  let doc;
  try {
    signal?.throwIfAborted();
    doc = await task.promise;
  } catch (error) {
    signal?.removeEventListener('abort', abort);
    void task.destroy();
    throw error;
  }
  return {
    pages: doc.numPages,
    async text(n) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      return content.items.map(item => 'str' in item ? item.str : '').join(' ');
    },
    async render(n, canvas, width, maxHeight = Infinity) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const ratio = window.devicePixelRatio || 1;
      const scale = Math.min(width / base.width, maxHeight / base.height);
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width / ratio}px`;
      // 0.206.1: narrower and narrower space (window reduced, strip docked) – side shrinks with, instead of under
      // The side columns are to be run; height follows the aspect ratio
      canvas.style.height = 'auto';
      canvas.style.maxWidth = '100%';
      await page.render({ canvas, viewport }).promise;
    },
    destroy: () => {
      signal?.removeEventListener('abort', abort);
      void task.destroy();
    },
  };
}
