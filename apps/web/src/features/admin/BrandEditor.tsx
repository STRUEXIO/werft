import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { BrandOrigin, Branding, BrandingDto, InsightStyle } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { accentStyle, contrast, readableOn } from '../../platform/branding.js';
import { queryClient } from '../../platform/queries.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { InsightFrame } from '../../ui/Insights.js';
import { Bar, Ring } from '../../ui/charts.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { ImagePicker, useSettingsSave } from './forms.js';
import { ProjectPhotoPicker } from './ProjectPhotoPicker.js';
import { isHexColor, normalizeColor } from '@werft/domain';
import { ColorPicker } from '../../ui/ColorPicker.js';

const BRAND_SWATCHES = ['#c2410c', '#1d4ed8', '#15803d', '#7c3aed', '#be123c', '#0f766e', '#334155'];
import { BrandPreview } from './BrandPreview.js';

type DesignTeam = { id: string; name: string; effective: Branding; own?: Branding };
const FALLBACK = '#c2410c';
const INSIGHT_LOOKS: InsightStyle[] = ['dark', 'plain', 'accent'];

export function BrandEditor({ url, projectId }: { url: string; projectId?: string }) {
  const q = useQuery({ queryKey: ['appearance', url], queryFn: () => api.get<BrandingDto>(url) });
  const teams = useQuery({
    queryKey: ['admin', projectId, 'design-teams'],
    queryFn: () => api.get<{ items: DesignTeam[] }>(`/api/projects/${projectId}/design-teams`),
    enabled: !!projectId,
  });
  if (q.error) return <Notice kind="error">{q.error.message}</Notice>;
  return q.data ? <BrandForm key={url} data={q.data} url={url} teams={teams.data?.items} /> : <p>{t('common.loading')}</p>;
}

/** Briefing AF27: Herkunft in Worten – „Arbeitsgruppe „Beispiel““, „Team „Grafik““, „Instanz“, „Standard“ */
export function originText(o: BrandOrigin | undefined): string {
  if (!o) return t('brand.level.parent');
  return o.name ? t(`brand.levelNamed.${o.level}` as 'brand.levelNamed.team', { name: o.name }) : t(`brand.level.${o.level}` as 'brand.level.team');
}

/**
 * Gestaltung bearbeiten (ADR 0032) mit Vorschau vor dem Speichern (Briefing AF27, ADR 0042): Änderungen wirken nur in
 * der eigenen Vorschau, bis „Speichern“ bestätigt ist; „Verwerfen“ stellt den Ausgangszustand wieder her. Übernommene
 * Werte nennen ihre Herkunft, eigene sind als Überschreibung erkennbar. Kontrastprobleme werden mit einer lesbaren
 * Alternative gezeigt. Bei paralleler Änderung: vergleichen, eigene erneut übernehmen oder den neuen Stand nehmen.
 */
function BrandForm({ data: initial, url, teams }: { data: BrandingDto; url: string; teams?: DesignTeam[] }) {
  const [data, setData] = useState(initial);
  const [branding, setBranding] = useState(initial.branding);
  const [conflict, setConflict] = useState<BrandingDto | null>(null);
  const form = useSettingsSave(url, initial.version, false, (current) => setConflict(current as BrandingDto));
  const team = teams?.find((x) => x.id === branding.teamId);
  const inherited: Branding = teams ? (team?.effective ?? data.defaults) : data.inherited;
  const originOf = (v: 'color' | 'logo' | 'insights'): BrandOrigin | undefined => {
    if (!teams) return data.origin?.[v];
    if (team?.own?.[v]) return { level: 'team', name: team.name };
    return data.defaultsOrigin?.[v];
  };
  // ADR 0247: look of the insight strips – own value or inherited (standard: dark)
  const insights: InsightStyle = branding.insights ?? inherited.insights ?? 'dark';
  const color = branding.color ?? inherited.color ?? FALLBACK;
  const logo = branding.logo ?? inherited.logo;
  const logoDark = branding.logoDark ?? inherited.logoDark ?? null;
  const dirty = JSON.stringify(branding) !== JSON.stringify(data.branding);
  const lightOk = contrast(color, '#ffffff') >= 4.5;
  // dunkle Darstellung: 3:1 (Hervorhebungen, Bedienelemente) – 4,5:1 auf Weiß und Schwarz zugleich ist nicht erreichbar
  const darkOk = contrast(color, '#09090b') >= 3;
  const suggestion = !lightOk ? readableOn(color, '#ffffff') : null;
  const level = data.level ?? 'project';

  async function save() {
    setConflict(null);
    const r = await form.save<BrandingDto>({ branding });
    if (r) {
      setData(r);
      setBranding(r.branding);
    }
  }
  const takeTheirs = () => {
    if (!conflict) return;
    setData(conflict);
    setBranding(conflict.branding);
    setConflict(null);
    void queryClient.invalidateQueries({ queryKey: ['appearance', url] });
  };

  const origin = (v: 'color' | 'logo' | 'insights', own: boolean, reset: () => void) => (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-600 dark:text-zinc-400" data-origin={v}>
      {own ? (
        <>
          <span className="rounded bg-amber-100 px-2 py-0.5 font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">{t('brand.own')}</span>
          <span>{t('brand.overrides', { origin: originText(originOf(v)) })}</span>
          <button type="button" onClick={reset} className="min-h-8 rounded px-1 font-medium text-[var(--color-accent-text)] hover:underline">
            {t('brand.takeFrom', { origin: originText(originOf(v)) })}
          </button>
        </>
      ) : (
        <span>{t('brand.inheritedFrom', { origin: originText(originOf(v)) })}</span>
      )}
    </p>
  );

  return (
    <Card>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div>
          <h2 className="text-lg font-semibold">{t('admin.appearance')}</h2>
          <p className="mt-1 text-sm text-zinc-500">{t('brand.levelIntro', { level: t(`brand.level.${level}` as 'brand.level.team') })}</p>
        </div>
        <div className="space-y-1">
          {/* ADR 0134: gemeinsamer Farbwähler – Vorschläge, nativer Wähler und editierbares HEX; Vererbung bleibt über „Zurücksetzen“ */}
          <p className="text-sm font-medium">{t('admin.color')}</p>
          <ColorPicker
            label={t('admin.color')}
            value={color}
            onChange={(c) => {
              const n = c ? normalizeColor(c) : null;
              if (n && isHexColor(n)) setBranding({ ...branding, color: n.toLowerCase() });
            }}
            palette={BRAND_SWATCHES.map((c, i) => ({ value: c, name: t('brand.swatch', { n: i + 1 }), css: c }))}
            data-brand-color=""
          />
          {origin('color', !!branding.color, () => setBranding({ ...branding, color: null }))}
          {(!lightOk || !darkOk) && (
            <Notice kind="error">
              <span className="block">{!lightOk ? t('brand.contrastLight', { ratio: contrast(color, '#ffffff').toFixed(1) }) : t('brand.contrastDark', { ratio: contrast(color, '#09090b').toFixed(1) })}</span>
              {suggestion && (
                <Button type="button" variant="ghost" onClick={() => setBranding({ ...branding, color: suggestion })}>
                  <span aria-hidden className="size-4 rounded" style={{ backgroundColor: suggestion }} /> {t('brand.useSuggestion', { color: suggestion })}
                </Button>
              )}
            </Notice>
          )}
        </div>
        <div className="space-y-1">
          <ImagePicker value={branding.logo} onChange={(l) => setBranding({ ...branding, logo: l })} />
          {origin('logo', !!branding.logo, () => setBranding({ ...branding, logo: null }))}
        </div>
        {level === 'workspace' && <div className="space-y-1" data-brand-workspace-icon="">
          <ImagePicker compact label={t('brand.workspaceIcon')} hint={t('brand.workspaceIconHint')} value={branding.workspaceIcon ?? null} onChange={workspaceIcon => setBranding({ ...branding, workspaceIcon })} />
        </div>}
        {/* 0.151 (ADR 0153): eigene Fassung für dunklen Hintergrund – vererbt wie das Logo */}
        <div className="space-y-1" data-brand-logo-dark="">
          <ImagePicker label={t('brand.logoDark')} hint={t('brand.logoDarkHint')} dark value={branding.logoDark ?? null} onChange={(l) => setBranding({ ...branding, logoDark: l })} />
        </div>
        {/* ADR 0248: cover picture for project head and lobby card – inherited like the logo */}
        <div className="space-y-1" data-brand-cover="">
          <ProjectPhotoPicker value={branding.cover ?? null} onChange={(cover) => setBranding({ ...branding, cover, coverFocus: 50 })} />
          {!branding.cover && data.cover?.inherited && <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('brand.inheritedFrom', { origin: originText(data.cover.origin) })}</p>}
          {/* ADR 0249: which part of the picture shows in the narrow head and on the cards */}
          {branding.cover && (
            <div className="space-y-2" data-brand-cover-focus="">
              <label className="block text-sm font-medium" htmlFor="cover-focus">
                {t('brand.coverFocus')}
              </label>
              <img src={branding.cover} alt="" className="h-20 w-full max-w-xl rounded-xl object-cover" style={{ objectPosition: `50% ${branding.coverFocus ?? 50}%` }} />
              <input id="cover-focus" type="range" min={0} max={100} step={5} value={branding.coverFocus ?? 50} onChange={(e) => setBranding({ ...branding, coverFocus: Number(e.target.value) })} className="w-full max-w-xl accent-[var(--color-accent)]" aria-valuetext={t('brand.coverFocusValue', { n: branding.coverFocus ?? 50 })} />
              <p className="flex max-w-xl justify-between text-xs text-zinc-500"><span>{t('brand.coverTop')}</span><span>{t('brand.coverBottom')}</span></p>
            </div>
          )}
        </div>
        {level === 'instance' && (
          <div className="space-y-1" data-brand-favicon="">
            <ImagePicker label={t('brand.favicon')} value={branding.favicon ?? null} onChange={(l) => setBranding({ ...branding, favicon: l })} />
          </div>
        )}
        {teams && (
          <Field label={t('admin.designTeam')} hint={t('brand.teamRule')}>
            <Select value={branding.teamId ?? ''} onChange={(e) => setBranding({ ...branding, teamId: e.target.value || null })}>
              <option value="">{t('admin.workspaceDefault')}</option>
              {teams.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <fieldset className="space-y-2" data-brand-insights={insights}>
          <legend className="text-sm font-medium">{t('brand.insights')}</legend>
          <p className="text-xs text-zinc-500">{t('brand.insightsHint')}</p>
          <div className="inline-flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800" role="radiogroup" aria-label={t('brand.insights')}>
            {INSIGHT_LOOKS.map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={insights === v}
                onClick={() => setBranding({ ...branding, insights: v })}
                className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm ${insights === v ? 'bg-white font-medium text-zinc-900 shadow-sm ring-1 ring-zinc-300 dark:bg-zinc-100 dark:ring-zinc-100' : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white'}`}
                data-brand-insights-option={v}
              >
                {t(`brand.insights.${v}` as MessageKey)}
              </button>
            ))}
          </div>
          {origin('insights', !!branding.insights, () => setBranding({ ...branding, insights: null }))}
          <div style={accentStyle(color)}>
            <InsightFrame look={insights} cover={branding.cover ? { url: branding.cover, focus: branding.coverFocus ?? 50 } : data.cover} aria-label={t('brand.insightsPreview')}>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <span className="flex items-center gap-3">
                  <Ring value={68} max={100} size={44} stroke={5}>
                    <span className="text-[10px] font-semibold">68%</span>
                  </Ring>
                  <span>
                    <span className="block text-xs text-zinc-500">{t('insights.tasks.done')}</span>
                    <span className="text-lg font-semibold tabular-nums">87<span className="text-sm font-normal text-zinc-500"> / 128</span></span>
                  </span>
                </span>
                <span>
                  <span className="block text-xs text-zinc-500">{t('stats.overdue')}</span>
                  <span className="text-lg font-semibold text-red-700 dark:text-red-400">3</span>
                </span>
                <span className="min-w-32 flex-1">
                  <span className="mb-1 block text-xs text-zinc-500">{t('glance.budget')}</span>
                  <Bar value={41} max={60} />
                </span>
              </div>
            </InsightFrame>
          </div>
        </fieldset>
        <BrandPreview color={color} logo={logo} logoDark={logoDark} level={level} />
        {dirty && <p className="text-xs text-zinc-600 dark:text-zinc-400" data-brand-draft="">{t('brand.onlyYou')}</p>}
        {conflict ? (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30" role="alert" data-brand-conflict="">
            <p className="font-medium">{t('brand.conflict')}</p>
            <dl className="grid grid-cols-[auto_auto_auto] items-center gap-x-3 gap-y-1">
              <span />
              <span className="text-xs text-zinc-500">{t('brand.theirs')}</span>
              <span className="text-xs text-zinc-500">{t('brand.mine')}</span>
              <dt>{t('admin.color')}</dt>
              <dd className="flex items-center gap-1">
                <span aria-hidden className="size-4 rounded" style={{ backgroundColor: conflict.effective.color ?? FALLBACK }} /> <span className="font-mono text-xs">{conflict.effective.color}</span>
              </dd>
              <dd className="flex items-center gap-1">
                <span aria-hidden className="size-4 rounded" style={{ backgroundColor: color }} /> <span className="font-mono text-xs">{color}</span>
              </dd>
              <dt>{t('admin.logo')}</dt>
              <dd>{conflict.effective.logo ? <img src={conflict.effective.logo} alt={t('brand.theirs')} className="size-8 object-contain" /> : '–'}</dd>
              <dd>{logo ? <img src={logo} alt={t('brand.mine')} className="size-8 object-contain" /> : '–'}</dd>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="primary" busy={form.busy} onClick={() => void save()}>
                {t('brand.keepMine')}
              </Button>
              <Button type="button" variant="ghost" onClick={takeTheirs}>
                {t('brand.takeTheirs')}
              </Button>
            </div>
          </div>
        ) : (
          form.feedback
        )}
        {!conflict && (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={form.busy} disabled={!dirty}>
              {t('common.save')}
            </Button>
            <Button type="button" variant="ghost" disabled={!dirty} onClick={() => setBranding(data.branding)}>
              {t('brand.discard')}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}
