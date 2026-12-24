import '../../i18n/deLazy.js';
import { useRef, useState, type ReactNode } from 'react';
import { Eye, Monitor, Moon, Sun } from 'lucide-react';
import { DEFAULT_DISPLAY_PREFS, type DisplayPrefs } from '@werft/contracts';
import { LANGUAGE_NAMES, LANGUAGES, language, storedLanguage, t, type Language, type MessageKey } from '../../i18n/index.js';
import { applyDisplay, currentDisplay, DETAIL_KIND_LIST, saveDisplay, saveLanguage } from '../../platform/display.js';
import { useMe } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';

/**
 * 0.151 (ADR 0153): persönliche Darstellung. Jede Wahl ist sofort als Vorschau sichtbar; „Übernehmen“ speichert im
 * Konto (alle Geräte), „Verwerfen“ stellt den vorigen Stand her, „Zurücksetzen“ wählt System/Normal/Dezent.
 */
export function DisplaySettings({ signedIn, onDone }: { signedIn: boolean; onDone?: () => void }) {
  const before = useRef(currentDisplay());
  const [d, setD] = useState<DisplayPrefs>(before.current);
  const [busy, setBusy] = useState(false);
  const meDefault = useMe().data?.detailDefault;
  const dirty = JSON.stringify(d) !== JSON.stringify(before.current);
  const pick = (patch: Partial<DisplayPrefs>) => {
    const next = { ...d, ...patch };
    setD(next);
    applyDisplay(next, false); // Vorschau – erst „Übernehmen“ merkt es sich
  };
  const [lang, setLang] = useState<Language | 'auto'>(storedLanguage() ?? 'auto');
  return (
    <section className="space-y-6" aria-label={t('look.title')} data-display-settings="">
      {/* ADR 0244: takes effect at once (the interface reloads in the new language), independent of „Übernehmen“ */}
      <Choice
        label={t('look.language')}
        value={lang}
        onChange={(v) => {
          const choice = v === 'auto' ? null : (v as Language);
          setLang(v as Language | 'auto');
          saveLanguage(choice, signedIn).catch(() => toast(t('look.savedLocal'), { kind: 'error' }));
        }}
        options={[{ value: 'auto', label: t('look.languageAuto') }, ...LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] }))]}
        hint={lang === 'auto' ? t('look.languageAutoHint', { language: LANGUAGE_NAMES[language] }) : t('look.languageHint')}
        data="language"
      />
      {/* ADR 0248: lively (font, colours, pictures, quiet rows) or calm (plain look) */}
      <Choice
        label={t('look.style')}
        value={d.style}
        onChange={(v) => pick({ style: v as DisplayPrefs['style'] })}
        options={[
          { value: 'lively', label: t('look.styleLively') },
          { value: 'calm', label: t('look.styleCalm') },
        ]}
        hint={t(d.style === 'calm' ? 'look.styleCalmHint' : 'look.styleLivelyHint')}
        data="style"
      />
      <Choice
        label={t('look.theme')}
        value={d.theme}
        onChange={(v) => pick({ theme: v as DisplayPrefs['theme'] })}
        options={[
          { value: 'system', label: t('look.system'), icon: <Monitor className="size-4" aria-hidden /> },
          { value: 'light', label: t('look.light'), icon: <Sun className="size-4" aria-hidden /> },
          { value: 'dark', label: t('look.dark'), icon: <Moon className="size-4" aria-hidden /> },
        ]}
        hint={d.theme === 'system' ? t('look.systemHint') : undefined}
        data="theme"
      />
      <Choice
        label={t('look.density')}
        value={d.density}
        onChange={(v) => pick({ density: v as DisplayPrefs['density'] })}
        options={[
          { value: 'normal', label: t('look.normal') },
          { value: 'compact', label: t('look.compact') },
        ]}
        hint={t('look.densityHint')}
        data="density"
      />
      {/* ADR 0373: project pages fitted (centred like the lobby) or full window width */}
      <Choice
        label={t('look.width')}
        value={d.width ?? 'fit'}
        onChange={(v) => pick({ width: v as NonNullable<DisplayPrefs['width']> })}
        options={[
          { value: 'fit', label: t('look.widthFit') },
          { value: 'full', label: t('look.widthFull') },
        ]}
        hint={t(d.width === 'full' ? 'look.widthFullHint' : 'look.widthFitHint')}
        data="width"
      />
      <Choice
        label={t('look.motion')}
        value={d.motion}
        onChange={(v) => pick({ motion: v as DisplayPrefs['motion'] })}
        options={[
          { value: 'subtle', label: t('look.subtle') },
          { value: 'reduced', label: t('look.reduced') },
        ]}
        hint={t('look.motionHint')}
        data="motion"
      />
      <Choice
        label={t('look.toolbar')}
        value={d.toolbar}
        onChange={(v) => pick({ toolbar: v as DisplayPrefs['toolbar'] })}
        options={[
          { value: 'auto', label: t('look.toolbarAuto') },
          { value: 'icons', label: t('look.toolbarIcons') },
          { value: 'text', label: t('look.toolbarText') },
        ]}
        hint={t(d.toolbar === 'auto' ? 'look.toolbarAutoHint' : d.toolbar === 'icons' ? 'look.toolbarIconsHint' : 'look.toolbarTextHint')}
        data="toolbar"
      />
      {/* ADR 0359/0360: Detailansichten – eine Wahl für alle, Abweichungen je Art (auch über den Knopf im Kopf jeder Ansicht) */}
      <Choice
        label={t('look.detailAll')}
        value={d.details?.all ?? meDefault ?? 'sheet'}
        onChange={(v) => pick({ details: { ...(d.details ?? {}), all: v as 'sheet' | 'full' } })}
        options={[
          { value: 'sheet', label: t('look.detailSheet') },
          { value: 'full', label: t('look.detailFull') },
        ]}
        hint={t('look.detailHint')}
        data="detail-all"
      />
      <details className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700" data-detail-kinds="" open={DETAIL_KIND_LIST.some((k) => d.details?.[k])}>
        <summary className="cursor-pointer text-sm font-medium">{t('look.detailKinds')}</summary>
        <div className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {DETAIL_KIND_LIST.map((k) => (
            <label key={k} className="flex items-center justify-between gap-2 text-sm">
              <span>{t(`look.detail.${k}`)}</span>
              <select
                className="min-h-11 rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-600 dark:bg-zinc-900"
                value={d.details?.[k] ?? ''}
                onChange={(e) => {
                  const details = { ...(d.details ?? {}) };
                  if (e.target.value) details[k] = e.target.value as 'sheet' | 'full';
                  else delete details[k];
                  pick({ details });
                }}
                data-detail={k}
              >
                <option value="">{t('look.detailLikeAll')}</option>
                <option value="sheet">{t('look.detailSheet')}</option>
                <option value="full">{t('look.detailFull')}</option>
              </select>
            </label>
          ))}
        </div>
      </details>
      {/* ADR 0246: insight strips above the tools – for all tools, plus the ones hidden one by one */}
      <Choice
        label={t('look.insights')}
        value={d.insights}
        onChange={(v) => pick({ insights: v as DisplayPrefs['insights'] })}
        options={[
          { value: 'on', label: t('look.insightsOn') },
          { value: 'off', label: t('look.insightsOff') },
        ]}
        hint={t(d.insights === 'on' ? 'look.insightsOnHint' : 'look.insightsOffHint')}
        data="insights"
      />
      {d.insights === 'on' && d.insightsHidden.length > 0 && (
        <div className="space-y-2" data-insights-hidden-list="">
          <p className="text-xs text-zinc-500">{t('look.insightsHidden')}</p>
          <div className="flex flex-wrap gap-2">
            {d.insightsHidden.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => pick({ insightsHidden: d.insightsHidden.filter((x) => x !== k) })}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 px-3 text-sm hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                data-insights-show={k}
              >
                <Eye className="size-4" aria-hidden />
                {t('look.insightsShow', { tool: t(`tools.${k}` as MessageKey) })}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          busy={busy}
          disabled={!dirty}
          data-display-save=""
          onClick={() => {
            setBusy(true);
            saveDisplay(d, signedIn).then(
              () => {
                before.current = d;
                setBusy(false);
                toast(t('look.saved'));
                onDone?.();
              },
              () => {
                setBusy(false);
                toast(t('look.savedLocal'), { kind: 'error' });
              },
            );
          }}
        >
          {t('look.apply')}
        </Button>
        {dirty && (
          <Button variant="ghost" onClick={() => (setD(before.current), applyDisplay(before.current, false))} data-display-discard="">
            {t('look.discard')}
          </Button>
        )}
        {JSON.stringify(d) !== JSON.stringify(DEFAULT_DISPLAY_PREFS) && (
          <Button variant="ghost" onClick={() => pick(DEFAULT_DISPLAY_PREFS)} data-display-reset="">
            {t('look.reset')}
          </Button>
        )}
      </div>
    </section>
  );
}

function Choice({ label, value, options, onChange, hint, data }: { label: string; value: string; options: { value: string; label: string; icon?: ReactNode }[]; onChange: (v: string) => void; hint?: string; data: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm transition-colors ${value === o.value ? 'bg-white font-medium text-zinc-900 shadow-sm ring-1 ring-zinc-300 dark:bg-zinc-100 dark:ring-zinc-100' : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white'}`}
            data-display-option={`${data}:${o.value}`}
          >
            {o.icon}
            {o.label}
          </button>
        ))}
      </div>
      {hint && <p className="text-xs text-zinc-500">{hint}</p>}
    </fieldset>
  );
}

/** Aus dem Profilmenü: nur die Darstellung, ohne das ganze Profil */
export default function DisplaySheet({ signedIn, onClose }: { signedIn: boolean; onClose: () => void }) {
  const start = useRef(currentDisplay());
  return (
    <Sheet
      open
      onClose={() => {
        // Schließen ohne „Übernehmen“ = Vorschau verwerfen
        if (JSON.stringify(currentDisplay()) !== JSON.stringify(start.current)) applyDisplay(start.current, false);
        onClose();
      }}
      title={t('look.title')}
    >
      <DisplaySettings
        signedIn={signedIn}
        onDone={() => {
          start.current = currentDisplay();
          onClose();
        }}
      />
    </Sheet>
  );
}
