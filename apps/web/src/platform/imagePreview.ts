/** Feste serverseitige Bildgrößen. Fremde URLs, SVG/PDF und Downloads bleiben unverändert. */
export function imagePreviewUrl(source: string, size: 320 | 1280): string {
  if (!/^\/api\/(?:files\/[^/?]+\/download|attachments\/[^/?]+|talk-attachments\/[^/?]+|messenger\/files\/[^/?]+|doc-assets\/[^/?]+)(?:\?|$)/.test(source)) return source;
  const [pathname, query = ''] = source.split('?');
  const params = new URLSearchParams(query);
  params.set('size', String(size));
  params.set('inline', '1');
  return pathname + '?' + params.toString();
}

