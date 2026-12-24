import { useEffect, useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api } from '../../platform/api.js';
import { preview } from '../../platform/preview.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
export function JournalExport({ projectId, filters, onClose }: { projectId: string; filters: Record<string,string>; onClose: () => void }) {
  const [format, setFormat] = useState('html'), [detail, setDetail] = useState('full'), [order, setOrder] = useState('asc');
  const [from, setFrom] = useState(filters.from ?? ''), [until, setUntil] = useState(filters.until ?? ''), [images, setImages] = useState(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [html, setHtml] = useState('');
  const frame = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => () => { frame.current?.remove(); }, []);
  async function run() {
    setError(''); setBusy(true); setHtml('');
    try {
      const url = `/api/projects/${projectId}/journal/export?${new URLSearchParams({ ...filters, from, until, format, detail, order, images: images ? '1' : '0' })}`;
      if (format === 'html') {
        const result = await api.get<{ html: string; count: number }>(url);
        if (!result.count) { setError(t('journal.exportEmpty')); return; }
        setHtml(result.html);
      } else {
        const p = preview();
        const response = await fetch(url, { credentials: 'same-origin', headers: p ? { 'x-werft-als': p.userId } : {} });
        if (!response.ok) { const problem = await response.json().catch(() => null); throw new Error(problem?.message ?? t('error.generic')); }
        const objectUrl = URL.createObjectURL(await response.blob()), a = document.createElement('a');
        a.href = objectUrl; a.download = `Projektprotokoll.${format}`; a.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      }
    } catch (err) { setError(err instanceof Error ? err.message : t('error.generic')); }
    finally { setBusy(false); }
  }
  async function print() {
    frame.current?.remove();
    const f = document.createElement('iframe'); frame.current = f;
    f.title = t('journal.exportPrint'); f.style.cssText = 'position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0';
    // Serverseitig aus dem geprüften Dokumentmodell erzeugt; keine Nutzerskripte oder externen Bilder.
    f.setAttribute('sandbox', 'allow-same-origin allow-modals');
    const loaded = new Promise<void>(resolve => { f.onload = () => resolve(); });
    f.srcdoc = html; document.body.append(f); await loaded;
    await Promise.all(Array.from(f.contentDocument?.images ?? []).map(img => img.complete ? Promise.resolve() : new Promise<void>(resolve => { img.onload = img.onerror = () => resolve(); setTimeout(resolve, 15000); })));
    f.contentWindow?.focus(); f.contentWindow?.print();
  }
  return <Sheet open wide title={t('journal.export')} onClose={onClose}><div className="space-y-6"><p className="text-sm text-zinc-500">{t('journal.exportHint')}</p><p className="rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-800">{t('journal.exportScope')}</p><div className="grid gap-3 sm:grid-cols-2"><Field label={t('journal.from')}><Input type="date" value={from} onChange={e => { setFrom(e.target.value); setHtml(''); }} /></Field><Field label={t('journal.until')}><Input type="date" value={until} onChange={e => { setUntil(e.target.value); setHtml(''); }} /></Field></div><Field label={t('journal.exportFormat')}><Select aria-label={t('journal.exportFormat')} className="w-full" value={format} onChange={e => { setFormat(e.target.value); setHtml(''); }}><option value="html">{t('journal.exportPdf')}</option><option value="xlsx">{t('journal.exportXlsx')}</option><option value="csv">{t('journal.exportCsv')}</option></Select></Field>{format === 'html' && <><Field label={t('journal.exportDetail')}><Select aria-label={t('journal.exportDetail')} className="w-full" value={detail} onChange={e => { setDetail(e.target.value); setHtml(''); }}><option value="full">{t('journal.exportFull')}</option><option value="compact">{t('journal.exportCompact')}</option></Select></Field>{detail === 'full' && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={images} onChange={e => { setImages(e.target.checked); setHtml(''); }} />{t('journal.exportImages')}</label>}</>}<Field label={t('journal.exportOrder')}><Select aria-label={t('journal.exportOrder')} className="w-full" value={order} onChange={e => { setOrder(e.target.value); setHtml(''); }}><option value="asc">{t('journal.exportAsc')}</option><option value="desc">{t('journal.exportDesc')}</option></Select></Field>{error && <p role="alert" className="text-sm text-red-700">{error}</p>}<div className="flex flex-wrap gap-2"><Button variant="primary" busy={busy} onClick={() => void run()} disabled={!!from && !!until && from > until}><Download className="size-4" />{t('journal.exportGo')}</Button>{html && <Button onClick={() => void print()}><Printer className="size-4" />{t('journal.exportPrint')}</Button>}</div>{html && <iframe title={t('journal.exportFull')} sandbox="allow-same-origin" srcDoc={html} className="h-96 w-full rounded-xl border border-zinc-200 bg-white" />}</div></Sheet>;
}
