import { useState } from 'react';
import type { ProjectSiteDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Button, Input } from '../../ui/ui.js';

export const SITE_LABELS = ['place.l.site', 'place.l.object', 'place.l.venue', 'place.l.location', 'place.l.shoot', 'place.l.work'] as const;

/** ADR 0350: edit label, address and directions note of a project place */
export function SiteEditor({ site, onSave, onCancel, onRemove }: { site: ProjectSiteDto | null; onSave: (s: ProjectSiteDto) => void; onCancel?: () => void; onRemove?: () => void }) {
  const [label, setLabel] = useState(site?.label ?? t('place.l.site'));
  const [address, setAddress] = useState(site?.address ?? '');
  const [note, setNote] = useState(site?.note ?? '');
  return (
    <form
      className="space-y-2"
      data-site-editor=""
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ label: label.trim() || t('place.l.site'), address: address.trim(), note: note.trim() });
      }}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <Input value={label} maxLength={40} list="site-labels" aria-label={t('place.label')} placeholder={t('place.label')} onChange={(e) => setLabel(e.target.value)} data-site-label="" />
        <Input value={address} maxLength={300} aria-label={t('place.address')} placeholder={t('place.addressPlaceholder')} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" data-site-address="" />
      </div>
      <datalist id="site-labels">
        {SITE_LABELS.map((k) => (
          <option key={k} value={t(k)} />
        ))}
      </datalist>
      <Input value={note} maxLength={300} aria-label={t('place.note')} placeholder={t('place.notePlaceholder')} onChange={(e) => setNote(e.target.value)} data-site-note="" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">
          {t('common.save')}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        {onRemove && site && (
          <Button variant="ghost" onClick={onRemove} data-site-remove="">
            {t('place.remove')}
          </Button>
        )}
      </div>
      <p className="text-xs text-zinc-500">{t('place.hint')}</p>
    </form>
  );
}
