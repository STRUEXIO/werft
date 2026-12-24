import { useEffect, type ReactNode } from 'react';
import type { PublicBrandDto } from '@werft/contracts';
import { accentStyle } from '../platform/branding.js';
import { useResolvedTheme } from '../platform/display.js';
import { useConfig } from '../platform/queries.js';

/**
 * Rahmen für Gastseiten ohne Konto (Freigabelink, Projektlink, Formular, Statusseite): dieselbe Optik wie die App –
 * Akzentfarbe und Logo des Projekts (mit der Vererbung aus der Gestaltung), Logo je Hell/Dunkel wie in der Kopfzeile
 * (fehlt die passende Fassung, steht die andere auf einer kontrastierenden Plakette), Favicon der Instanz.
 */
/** `bare` (ADR 0304): embedded in another site – no header, no page background, little padding */
export function GuestFrame({ brand, title, children, width = 'max-w-3xl', bare = false }: { brand?: PublicBrandDto | null; title?: string | null; children: ReactNode; width?: string; bare?: boolean }) {
  const config = useConfig();
  const theme = useResolvedTheme();
  const light = brand ? brand.logo : (config.data?.logo ?? null);
  const dark = brand ? brand.logoDark : (config.data?.logoDark ?? null);
  const src = theme === 'dark' ? (dark ?? light) : (light ?? dark);
  const plate = theme === 'dark' ? !dark && !!light : !light && !!dark;
  const color = brand?.color ?? config.data?.color ?? null;
  useEffect(() => {
    const fav = config.data?.favicon;
    if (!fav) return;
    for (const l of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
      l.href = fav;
      l.removeAttribute('sizes');
      l.type = fav.slice(5, fav.indexOf(';'));
    }
  }, [config.data?.favicon]);
  if (bare)
    return (
      <div style={accentStyle(color)} data-guest-frame="" data-guest-bare="">
        <main className={`mx-auto px-3 py-4 ${width}`}>{children}</main>
      </div>
    );
  return (
    <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950" style={accentStyle(color)} data-guest-frame="">
      <div className="h-1 bg-[var(--color-accent)] print:hidden" aria-hidden />
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 print:border-0 print:bg-transparent">
        <div className={`mx-auto flex min-h-14 items-center gap-3 px-4 py-2 ${width}`}>
          <img src={src ?? '/icon.svg'} alt="" data-guest-logo={src ? (src === dark && dark ? 'dark' : 'light') : 'werft'} className={`max-h-10 w-auto max-w-40 shrink-0 object-contain ${src ? '' : 'size-8'} ${plate ? (theme === 'dark' ? 'rounded-md bg-white p-1' : 'rounded-md bg-zinc-900 p-1') : ''}`} />
          {title && <>
            <span aria-hidden className="h-6 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700" />
            <span className="min-w-0 truncate text-sm font-semibold text-zinc-800 dark:text-zinc-100">{title}</span>
          </>}
        </div>
      </header>
      <main className={`mx-auto px-4 py-8 print:max-w-none print:p-0 ${width}`}>{children}</main>
    </div>
  );
}
