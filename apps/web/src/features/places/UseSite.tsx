import type { ProjectSiteDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

/** ADR 0350: take over the project place into an empty location field */
export function UseSite({ site, value, onUse }: { site: ProjectSiteDto | null | undefined; value: string; onUse: (address: string) => void }) {
  if (!site?.address || value.trim()) return null;
  return (
    <Button type="button" variant="ghost" className="-mt-1 self-start" onClick={() => onUse(site.address)} data-use-site="">
      {t('place.use', { label: site.label })}
    </Button>
  );
}
