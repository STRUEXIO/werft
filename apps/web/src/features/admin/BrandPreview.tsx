import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { BrandLevel } from '@werft/contracts';
import { accentStyle } from '../../platform/branding.js';
import { t } from '../../i18n/index.js';

/**
 * Briefing AF27: realistische Beispieloberfläche – Kopf, Navigation, Projektfläche, Aufgabenzeile und geöffneter
 * Dialog – nur mit generischen Inhalten (keine echten Projekte oder Aufgaben). Die Farbe wirkt nur in diesem Rahmen.
 * Umschalter für Handybreite, dunkle Darstellung und lange Namen. Statusfarben bleiben fest.
 */
export function BrandPreview({ color, logo, logoDark = null, level }: { color: string; logo: string | null; logoDark?: string | null; level: BrandLevel }) {
  const [mobile, setMobile] = useState(false);
  const [dark, setDark] = useState(false);
  const [long, setLong] = useState(false);
  const name = long ? t('brand.sample.longName') : t('brand.sample.name');
  const toggle = (label: string, on: boolean, set: (v: boolean) => void) => (
    <label className="flex min-h-9 items-center gap-2 text-xs">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
      {label}
    </label>
  );
  return (
    <section aria-label={t('brand.previewTitle')} className="space-y-2" data-brand-preview="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('brand.previewTitle')}</h3>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t('brand.previewLevel', { level: t(`brand.level.${level}` as 'brand.level.team') })}</span>
      </div>
      <div className="flex flex-wrap gap-x-4">
        {toggle(t('brand.previewMobile'), mobile, setMobile)}
        {toggle(t('brand.previewDark'), dark, setDark)}
        {toggle(t('brand.previewLong'), long, setLong)}
      </div>
      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-zinc-100 p-2 dark:border-zinc-700 dark:bg-zinc-800">
        <div
          style={accentStyle(color)}
          data-preview-color={color}
          className={`${dark ? 'dark bg-zinc-950 text-zinc-100' : 'bg-white text-zinc-900'} mx-auto overflow-hidden rounded-lg shadow-sm ${mobile ? 'w-[390px] max-w-full' : 'w-full'}`}
        >
          {/* Kopf */}
          <div className={`flex items-center gap-2 border-b px-3 py-2 ${dark ? 'border-zinc-800' : 'border-zinc-200'}`}>
            {(() => {
              // 0.151: wie im Kopf – passende Fassung je Modus, sonst die andere auf kontrastierender Plakette
              const src = dark ? (logoDark ?? logo) : (logo ?? logoDark);
              const plate = dark ? !logoDark && !!logo : !logo && !!logoDark;
              return src ? (
                <img src={src} alt={t('brand.previewLogo')} data-preview-logo={src === logoDark && logoDark ? 'dark' : 'light'} className={`size-7 shrink-0 rounded object-contain ${plate ? (dark ? 'bg-white p-0.5' : 'bg-zinc-900 p-0.5') : ''}`} />
              ) : (
                <span aria-hidden className="size-7 shrink-0 rounded bg-[var(--color-accent)]" />
              );
            })()}
            <span className="min-w-0 truncate text-sm font-semibold" title={name}>
              {name}
            </span>
            <span className="ml-auto flex shrink-0 gap-1 text-xs">
              <span className="rounded-full bg-[var(--color-accent)] px-2 py-1 font-medium text-[var(--color-on-accent)]">{t('brand.sample.lobby')}</span>
              {!mobile && <span className="rounded-full px-2 py-1">{t('brand.sample.myDay')}</span>}
            </span>
          </div>
          {/* Werkzeugleiste */}
          <div className={`flex gap-4 border-b px-3 text-xs ${dark ? 'border-zinc-800' : 'border-zinc-200'}`}>
            <span className="border-b-2 border-[var(--color-accent)] py-2 font-medium">{t('brand.sample.tasks')}</span>
            <span className="py-2 text-zinc-500">{t('brand.sample.overview')}</span>
            {!mobile && <span className="py-2 text-zinc-500">{t('brand.sample.files')}</span>}
          </div>
          {/* Projektfläche mit Aufgabenzeilen */}
          <div className="space-y-1 p-3 text-sm">
            <div className={`flex items-center gap-2 rounded-lg px-2 py-2 ${dark ? 'bg-zinc-900' : 'bg-zinc-50'}`}>
              <input type="checkbox" readOnly checked className="size-4 accent-[var(--color-accent)]" aria-label={t('brand.sample.task1')} tabIndex={-1} />
              <span className="min-w-0 flex-1 truncate line-through opacity-60">{t('brand.sample.task1')}</span>
              <span className="rounded bg-emerald-100 px-2 text-xs text-emerald-800">{t('brand.sample.done')}</span>
            </div>
            <div className="flex items-center gap-2 rounded-lg px-2 py-2">
              <input type="checkbox" readOnly className="size-4 accent-[var(--color-accent)]" aria-label={t('brand.sample.task2')} tabIndex={-1} />
              <span className="min-w-0 flex-1 truncate">{t('brand.sample.task2')}</span>
              <span className="rounded bg-red-100 px-2 text-xs text-red-800">{t('brand.sample.overdue')}</span>
            </div>
            <p className="px-2 text-xs">
              <span className="font-medium text-[var(--color-accent-text)] underline" data-preview-link="">
                {t('brand.sample.link')}
              </span>
            </p>
            {/* geöffneter Dialog */}
            <div className={`mt-2 rounded-xl border p-3 shadow ${dark ? 'border-zinc-700 bg-zinc-900' : 'border-zinc-200 bg-white'}`}>
              <p className="text-sm font-semibold">{t('brand.sample.dialog')}</p>
              <p className="mt-1 text-xs text-zinc-500">{t('brand.sample.dialogText')}</p>
              <div className="mt-2 flex gap-2">
                <span className="rounded-lg bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-[var(--color-on-accent)]">{t('brand.sample.confirm')}</span>
                <span className="rounded-lg px-3 py-2 text-xs">{t('common.cancel')}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className="text-xs text-zinc-500">{t('brand.statusFixed')}</p>
    </section>
  );
}
