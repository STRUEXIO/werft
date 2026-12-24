import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { t, locale } from '../../i18n/index.js';
import { exportSource, type ExportModel } from '../../platform/viewExport.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';
import { rowCount, toCsv, toHtml, toXlsx } from './formats.js';

type Format = 'html' | 'xlsx' | 'csv';

/**
 * 0.201.0: Exportfenster für jede Ansicht. Holt beim Öffnen den Stand der Ansicht (genau das Sichtbare) und gibt ihn
 * als Druck/PDF, Excel oder CSV aus – wie beim Projektjournal.
 */
export default function ExportSheet({ project, onClose }: { project: string; onClose: () => void }) {
  const [model, setModel] = useState<ExportModel | null>(null);
  const [error, setError] = useState('');
  const [format, setFormat] = useState<Format>('html');
  const [html, setHtml] = useState('');
  const frame = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => () => frame.current?.remove(), []);
  useEffect(() => {
    const src = exportSource();
    if (!src) return setError(t('export.none'));
    Promise.resolve()
      .then(src)
      .then(setModel, (e: unknown) => setError(e instanceof Error ? e.message : t('error.generic')));
  }, []);
  const meta = { project, stamp: new Date().toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) };
  const n = model ? rowCount(model) : 0;
  const file = (ext: string) => `${(model?.file ?? 'Export').replace(/[\\/:*?"<>|]+/g, ' ').trim()} ${new Date().toISOString().slice(0, 10)}.${ext}`;
  const download = (data: BlobPart, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const run = () => {
    if (!model) return;
    if (format === 'html') setHtml(toHtml(model, meta));
    else if (format === 'xlsx') download(toXlsx(model, meta) as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', file('xlsx'));
    else download(toCsv(model), 'text/csv;charset=utf-8', file('csv'));
  };
  const print = async () => {
    frame.current?.remove();
    const f = document.createElement('iframe');
    frame.current = f;
    f.title = t('export.print');
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:297mm;height:210mm;border:0';
    // Aus geprüftem Text erzeugt (alles escapt), keine Skripte und keine externen Inhalte
    f.setAttribute('sandbox', 'allow-same-origin allow-modals');
    const loaded = new Promise<void>((resolve) => (f.onload = () => resolve()));
    f.srcdoc = html;
    document.body.append(f);
    await loaded;
    f.contentWindow?.focus();
    f.contentWindow?.print();
  };
  return (
    <Sheet open wide title={t('export.title')} onClose={onClose}>
      <div className="space-y-6" data-view-export="">
        <p className="text-sm text-zinc-500">{t('export.hint')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        {!error && !model && <p className="text-sm text-zinc-500">{t('export.loading')}</p>}
        {model && (
          <>
            <div className="rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-800" data-export-scope="">
              <p className="font-medium">
                {model.title} · {n === 1 ? t('export.row') : t('export.rows', { n })}
              </p>
              {model.scope.map((s) => (
                <p key={s} className="text-zinc-600 dark:text-zinc-300">
                  {s}
                </p>
              ))}
            </div>
            {n === 0 ? (
              <Notice kind="info">{t('export.empty')}</Notice>
            ) : (
              <>
                <Field label={t('export.format')}>
                  <Select aria-label={t('export.format')} className="w-full" value={format} onChange={(e) => (setFormat(e.target.value as Format), setHtml(''))}>
                    <option value="html">{t('export.pdf')}</option>
                    <option value="xlsx">{t('export.xlsx')}</option>
                    <option value="csv">{t('export.csv')}</option>
                  </Select>
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={run} data-export-go="">
                    <Download className="size-4" aria-hidden />
                    {t('export.go')}
                  </Button>
                  {html && (
                    <Button onClick={() => void print()} data-export-print="">
                      <Printer className="size-4" aria-hidden />
                      {t('export.print')}
                    </Button>
                  )}
                </div>
                {html && <iframe title={model.title} sandbox="allow-same-origin" srcDoc={html} className="h-96 w-full rounded-xl border border-zinc-200 bg-white" data-export-preview="" />}
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
