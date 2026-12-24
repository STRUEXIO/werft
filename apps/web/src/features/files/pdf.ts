/**
 * PDF-Vorschau (Paket P11) – erst beim Öffnen eines PDFs geladen (eigenes Paket, eigener Worker). pdf.js zeichnet
 * aus den Bytes auf Canvas; der Browser öffnet das PDF nie als eigenes Dokument (Sandbox-Regel für Downloads).
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfDoc {
  pages: number;
  render(page: number, canvas: HTMLCanvasElement, width: number, maxHeight?: number): Promise<void>;
  destroy(): void;
}

export async function openPdf(bytes: ArrayBuffer, signal?: AbortSignal): Promise<PdfDoc> {
  // Keine XFA-Formulare (aktive Inhalte); pdf.js führt seit Version 5 keine PDF-Skripte über eval aus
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
    async render(n, canvas, width, maxHeight = Infinity) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const ratio = window.devicePixelRatio || 1;
      const scale = Math.min(width / base.width, maxHeight / base.height);
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width / ratio}px`;
      // 0.206.1: schmaler werdender Platz (Fenster verkleinert, Leiste angedockt) – Seite schrumpft mit, statt unter
      // die Nebenspalte zu laufen; Höhe folgt dem Seitenverhältnis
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
