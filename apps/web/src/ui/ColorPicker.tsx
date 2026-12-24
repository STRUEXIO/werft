import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, Pipette } from 'lucide-react';
import { normalizeColor, isHexColor } from '@werft/domain';
import { t } from '../i18n/index.js';
import { Button } from './ui.js';
import { Popover } from './Popover.js';

/**
 * ADR 0134 (Briefing Paket C): ein gemeinsamer Farbwähler für jede frei zuweisbare Farbe. Palette als schnelle
 * Auswahl, daneben „Eigene Farbe“ mit nativem Farbwähler und editierbarem HEX – beide synchron. Ungültige Eingaben werden
 * am Feld erklärt und nicht übernommen. Optional „Keine Farbe“ bzw. „Geerbt/Standard“. Alle Knöpfe `type="button"`,
 * damit eine Farbwahl nie ein Formular abschickt.
 *
 * `mode="direct"`: jede gültige Wahl gilt sofort (bestehende direkte Speicherlogik). `mode="apply"`: Entwurf mit
 * „Übernehmen“ und „Abbrechen“.
 */
export type Swatch = { value: string; name: string; css: string };

export function ColorPicker({
  label,
  value,
  onChange,
  palette,
  none,
  mode = 'direct',
  preview,
  onCancel,
  ...data
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  palette: Swatch[];
  /** Beschriftung für „ohne eigene Farbe“ (Keine Farbe / Geerbt / Standard); fehlt sie, gibt es diese Wahl nicht */
  none?: string;
  mode?: 'direct' | 'apply';
  /** Vorschau der tatsächlichen Verwendung (Chip, Akzent, Kopfzeile …) */
  preview?: (v: string | null) => ReactNode;
  onCancel?: () => void;
} & { [k: `data-${string}`]: string }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(value);
  const inPalette = (v: string | null) => !!v && palette.some((p) => p.value.toUpperCase() === v.toUpperCase());
  const [custom, setCustom] = useState(() => !!value && !inPalette(value));
  const [hex, setHex] = useState(() => (value && isHexColor(normalizeColor(value)) ? normalizeColor(value)! : ''));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (mode === 'direct') {
      setDraft(value);
      if (value && !inPalette(value)) {
        setCustom(true);
        setHex(normalizeColor(value) ?? '');
      }
    }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (v: string | null) => {
    setDraft(v);
    setError(null);
    if (mode === 'direct') onChange(v);
  };
  const typeHex = (raw: string) => {
    setHex(raw);
    const n = normalizeColor(raw.startsWith('#') ? raw : `#${raw}`);
    if (n && isHexColor(n)) {
      setError(null);
      pick(n);
    } else setError(raw.trim() ? t('color.invalid') : null);
  };
  const nativeValue = (isHexColor(normalizeColor(draft ?? '')) ? normalizeColor(draft!)! : (palette.find((p) => p.value === draft)?.css ?? '#888888')).toLowerCase();
  const selected = (v: string | null) => (v === null ? draft === null : !!draft && !custom && draft.toUpperCase() === v.toUpperCase());
  const swatchCls = 'grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]';
  const ring = 'grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-white dark:ring-offset-zinc-900';

  return (
    <div className="space-y-3" data-color-picker="" {...data}>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1">
        {none !== undefined && (
          <button type="button" role="radio" aria-checked={selected(null) && !custom} onClick={() => (setCustom(false), pick(null))} aria-label={none} title={none} className={swatchCls} data-color-none="">
            <span aria-hidden className={`${ring} border-2 border-dashed border-zinc-400 ${selected(null) && !custom ? 'ring-2 ring-zinc-900 dark:ring-white' : ''}`} />
          </button>
        )}
        {palette.map((p) => (
          <button key={p.value} type="button" role="radio" aria-checked={selected(p.value)} onClick={() => (setCustom(false), pick(p.value))} aria-label={p.name} title={p.name} className={swatchCls} data-color-swatch={p.value}>
            <span aria-hidden className={`${ring} ${selected(p.value) ? 'ring-2 ring-zinc-900 dark:ring-white' : ''}`} style={{ background: p.css }}>
              {selected(p.value) && <Check className="size-4 text-white mix-blend-difference" />}
            </span>
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          onClick={() => {
            setCustom(true);
            const n = normalizeColor(hex);
            if (n && isHexColor(n)) pick(n);
          }}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-zinc-300 px-3 text-sm aria-checked:border-[var(--color-accent)] aria-checked:font-medium dark:border-zinc-700"
          data-color-custom=""
        >
          <span aria-hidden className="size-4 rounded-full border border-zinc-300" style={{ background: custom && draft && isHexColor(normalizeColor(draft)) ? draft : 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }} />
          {t('color.custom')}
        </button>
      </div>
      {custom && (
        <div className="flex flex-wrap items-start gap-3" data-color-custom-fields="">
          <label className="space-y-1 text-sm">
            <span className="flex items-center gap-1 font-medium">
              <Pipette className="size-4" aria-hidden /> {t('color.pick')}
            </span>
            <input type="color" value={nativeValue} onChange={(e) => (setHex(e.target.value.toUpperCase()), setError(null), pick(normalizeColor(e.target.value)))} className="block h-11 w-16 cursor-pointer rounded-lg border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900" data-color-native="" />
          </label>
          <div className="space-y-1 text-sm">
            <label htmlFor={`${id}-hex`} className="block font-medium">
              {t('color.hex')}
            </label>
            <input
              id={`${id}-hex`}
              value={hex}
              onChange={(e) => typeHex(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
              placeholder="#146B62"
              maxLength={7}
              spellCheck={false}
              aria-invalid={!!error}
              aria-describedby={error ? `${id}-err` : undefined}
              className="block min-h-11 w-32 rounded-lg border border-zinc-300 bg-white px-3 font-mono text-sm uppercase aria-invalid:border-red-600 dark:border-zinc-700 dark:bg-zinc-900"
              data-color-hex=""
            />
            {error && (
              <span id={`${id}-err`} role="alert" className="block text-sm text-red-700 dark:text-red-400" data-color-error="">
                {error}
              </span>
            )}
          </div>
        </div>
      )}
      {preview && (
        <div className="rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900" data-color-preview="">
          <p className="mb-2 text-xs text-zinc-500">{t('color.preview')}</p>
          {preview(draft)}
        </div>
      )}
      {mode === 'apply' && (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" disabled={!!error || (custom && !isHexColor(normalizeColor(draft ?? '')))} onClick={() => onChange(draft)} data-color-apply="">
            {t('color.apply')}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Farbe in Listen (Labels, Auswahloptionen): Knopf mit Farbmarke und Namen öffnet den Wähler mit Vorschau,
 * „Übernehmen“ speichert, „Abbrechen“ verwirft.
 */
export function ColorButton({ label, value, palette, onSave, mark, preview, none, ...data }: { label: string; value: string | null; palette: Swatch[]; onSave: (v: string | null) => void; mark: ReactNode; preview?: (v: string | null) => ReactNode; none?: string } & { [k: `data-${string}`]: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={label}
      anchor={
        <button type="button" onClick={() => setOpen(true)} aria-label={label} title={label} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800" {...data}>
          {mark}
          <span className="sr-only sm:not-sr-only">{t('color.change')}</span>
        </button>
      }
    >
      {open && (
        <div className="w-full">
          <ColorPicker label={label} value={value} palette={palette} none={none} mode="apply" preview={preview} onCancel={() => setOpen(false)} onChange={(v) => (onSave(v), setOpen(false))} />
        </div>
      )}
    </Popover>
  );
}
