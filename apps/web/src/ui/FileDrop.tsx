import '../i18n/deLazy.js';
import { useId, useRef, useState, type InputHTMLAttributes } from 'react';
import { Upload } from 'lucide-react';
import { t } from '../i18n/index.js';

/** Gemeinsame Dateiauswahl; Maus, Tastatur, Touch und native Dateien per Ziehen nutzen denselben Weg. */
export function FileDrop({ label, hint, accept, multiple, disabled, compact, onFiles, inputProps }: {
  label: string; hint?: string; accept?: string; multiple?: boolean; disabled?: boolean; compact?: boolean;
  onFiles: (files: File[]) => void;
  inputProps?: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'accept' | 'multiple' | 'disabled'> & { [key: `data-${string}`]: string };
}) {
  const input = useRef<HTMLInputElement>(null), depth = useRef(0);
  const id = useId();
  const [over, setOver] = useState(false), [error, setError] = useState('');
  const select = (files: File[]) => {
    if (disabled || !files.length) return;
    if (!multiple && files.length > 1) { setError(t('upload.single')); return; }
    const formats = accept?.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
    if (formats?.length && files.some(file => !formats.some(format => format.startsWith('.') ? file.name.toLowerCase().endsWith(format) : format.endsWith('/*') ? file.type.toLowerCase().startsWith(format.slice(0, -1)) : file.type.toLowerCase() === format))) { setError(t('upload.typeError')); return; }
    setError(''); onFiles(files);
  };
  return <div className="min-w-0 space-y-2" data-file-drop="" data-drag-over={over || undefined}
    onDragEnter={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); depth.current++; if (!disabled) setOver(true); } }}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'; } }}
    onDragLeave={e => { if (e.dataTransfer.types.includes('Files')) { e.stopPropagation(); if (--depth.current <= 0) { depth.current = 0; setOver(false); } } }}
    onDrop={e => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); depth.current = 0; setOver(false); select([...e.dataTransfer.files]); }}>
    <input {...inputProps} ref={input} type="file" hidden accept={accept} multiple={multiple} disabled={disabled} aria-label={label}
      onChange={e => { const files = [...e.currentTarget.files ?? []]; e.currentTarget.value = ''; select(files); }} />
    <button type="button" disabled={disabled} aria-invalid={!!error || inputProps?.['aria-invalid'] || undefined} aria-describedby={[hint && `${id}-formats`, error && `${id}-error`, inputProps?.['aria-describedby']].filter(Boolean).join(' ')} onClick={() => input.current?.click()}
      className={`flex min-h-11 w-full items-center justify-center gap-3 rounded-xl border-2 border-dashed text-center text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${compact ? 'px-3 py-2' : 'flex-col p-4'} ${over ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : 'border-zinc-300 bg-zinc-50 hover:border-[var(--color-accent)] hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:bg-zinc-800'}`}>
      <Upload className={`${compact ? 'size-4' : 'size-6'} shrink-0 text-zinc-500`} aria-hidden />
      <span className="min-w-0 break-words"><span className="block font-medium">{label}</span><span className="mt-1 block text-xs font-normal text-zinc-500" id={`${id}-hint`}>{t(multiple ? 'upload.dropMany' : 'upload.dropOne')}</span></span>
    </button>
    {hint && <p id={`${id}-formats`} className="text-xs text-zinc-500">{hint}</p>}
    {error && <p id={`${id}-error`} role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
  </div>;
}
