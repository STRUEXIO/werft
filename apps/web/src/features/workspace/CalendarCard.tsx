import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { WorkspaceDto } from '@werft/contracts';
import { HOLIDAY_REGION_NAMES, HOLIDAY_REGIONS, holidaysOf, type HolidayRegion } from '@werft/domain';
import { formatDate, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Select } from '../../ui/ui.js';

/**
 * Kalender der Arbeitsgruppe (ADR 0102): Zeitzone als Vorgabe für neue Termine und Feiertagskalender für alle
 * „Werktage“ (Stichtage aus Vorlagen, Regeln, Erinnerungen). Vorgabe: Europe/Berlin und Baden-Württemberg.
 */
const ZONES = ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/London', 'Europe/Paris', 'Europe/Madrid', 'Europe/Rome', 'Europe/Warsaw', 'Europe/Helsinki', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'UTC'];

export function CalendarCard({ ws }: { ws: WorkspaceDto }) {
  const [zone, setZone] = useState(ws.timeZone);
  const [region, setRegion] = useState<HolidayRegion>(ws.holidays);
  const [busy, setBusy] = useState(false);
  const year = new Date().getFullYear();
  const list = holidaysOf(year, region);
  const dirty = zone !== ws.timeZone || region !== ws.holidays;
  async function save() {
    setBusy(true);
    try {
      const r = await api.patch<WorkspaceDto>(`/api/workspaces/${ws.id}`, { opId: newOpId(), expectedVersion: ws.version, patch: { timeZone: zone, holidays: region } });
      queryClient.setQueryData(keys.workspace(ws.id), r);
      toast(t('wscal.saved'), { kind: 'success' });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-4" data-workspace-calendar="">
        <h2 className="text-lg font-semibold">{t('wscal.title')}</h2>
        <Field label={t('wscal.zone')} hint={t('wscal.zoneHint')}>
          <Select value={zone} onChange={(e) => setZone(e.target.value)}>
            {[...new Set([ws.timeZone, ...ZONES])].map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('wscal.holidays')} hint={region === 'none' ? t('wscal.noneHint') : t('wscal.holidaysHint', { region: HOLIDAY_REGION_NAMES[region] })}>
          <Select value={region} onChange={(e) => setRegion(e.target.value as HolidayRegion)}>
            {HOLIDAY_REGIONS.map((r) => (
              <option key={r} value={r}>
                {HOLIDAY_REGION_NAMES[r]}
              </option>
            ))}
          </Select>
        </Field>
        {list.length > 0 && (
          <details className="text-sm" data-holiday-list="">
            <summary className="cursor-pointer">{t('wscal.list', { n: list.length, year })}</summary>
            <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
              {list.map((h) => (
                <li key={h.day} className="flex gap-2">
                  <span className="w-24 shrink-0 tabular-nums text-zinc-500">{formatDate(`${h.day}T12:00:00Z`)}</span>
                  <span>{h.name}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>
          {t('common.save')}
        </Button>
      </div>
    </Card>
  );
}
