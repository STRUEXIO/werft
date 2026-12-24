import { Copy, Map as MapIcon, Navigation } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import type { ProjectSiteDto } from '@werft/contracts';
import { isWebAddress, mapUrl, placeAddress, routeUrl } from './maps.js';

const link = 'inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';

/** ADR 0350: map, route and copy for an address (nothing is loaded before a tap) */
export function PlaceLinks({ address, site, copy = true }: { address: string | null | undefined; site?: ProjectSiteDto | null; copy?: boolean }) {
  const a = site !== undefined ? placeAddress(address, site) : address?.trim();
  if (!a || isWebAddress(a)) return null;
  const via = site?.address && a === site.address && address?.trim() !== site.address;
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-place-links="">
      {via && (
        <span className="w-full text-xs text-zinc-500" data-place-via="">
          {t('place.via', { label: site.label, address: site.address })}
        </span>
      )}
      <a className={link} href={mapUrl(a)} target="_blank" rel="noopener noreferrer" data-place-map="">
        <MapIcon className="size-4" aria-hidden /> {t('place.map')}
      </a>
      <a className={link} href={routeUrl(a)} target="_blank" rel="noopener noreferrer" data-place-route="">
        <Navigation className="size-4" aria-hidden /> {t('place.route')}
      </a>
      {copy && (
        <button
          type="button"
          className={link}
          onClick={() => void copyText(a).then((done) => (done ? toast(t('place.copied')) : toast(t('error.generic'), { kind: 'error' })))}
          data-place-copy=""
        >
          <Copy className="size-4" aria-hidden /> {t('place.copy')}
        </button>
      )}
    </span>
  );
}
