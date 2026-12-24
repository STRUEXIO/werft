/**
 * ADR 0350: links to a place – no map tiles or geocoding in Werft. Nothing is sent anywhere until the person taps a
 * link; the address then goes to OpenStreetMap or the phone's own map app.
 */
const ua = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);
const isApple = () => /iPhone|iPad|iPod|Macintosh/.test(ua()) && typeof document !== 'undefined' && 'ontouchend' in document;
const isAndroid = () => /Android/.test(ua());

/** looks like a web address (online meeting) – no map for it */
export const isWebAddress = (s: string) => /^\s*(https?:\/\/|www\.)/i.test(s);

/**
 * A location without a number ("Baustelle", "Juryraum", "Saal") is a part of the project place: map and route then go
 * to the project address. Anything with a number is taken as an address of its own.
 */
export function placeAddress(location: string | null | undefined, site: { address: string } | null | undefined): string | null {
  const l = location?.trim();
  if (!l || isWebAddress(l)) return null;
  if (site?.address && !/\d/.test(l)) return site.address;
  return l;
}

export function mapUrl(address: string): string {
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(address.trim())}`;
}

/** route from where the person is: the phone's map app, otherwise OpenStreetMap directions */
export function routeUrl(address: string): string {
  const q = encodeURIComponent(address.trim());
  if (isApple()) return `https://maps.apple.com/?daddr=${q}`;
  if (isAndroid()) return `geo:0,0?q=${q}`;
  return `https://www.openstreetmap.org/directions?to=${q}`;
}
