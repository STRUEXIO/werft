import type { AreaDto } from '@werft/contracts';

/** ADR 0232: Pfade im Bereichsbaum (rein, ohne Oberfläche) */

/** Kette vom obersten Bereich bis zum Bereich selbst */
export function areaChain<A extends Pick<AreaDto, 'id' | 'name' | 'parentId'>>(areas: A[], id: string | null): A[] {
  const out: A[] = [];
  for (let a = id ? areas.find((x) => x.id === id) : undefined; a && out.length < 12; a = a.parentId ? areas.find((x) => x.id === a!.parentId) : undefined) {
    if (out.includes(a)) break;
    out.unshift(a);
  }
  return out;
}

/** Teil der Kette unterhalb des gewählten Bereichs – leer, wenn der Inhalt im gewählten Bereich selbst liegt */
export function relativeChain(areas: AreaDto[], id: string | null, selected: string): AreaDto[] {
  const chain = areaChain(areas, id);
  const at = chain.findIndex((a) => a.id === selected);
  return at < 0 ? chain : chain.slice(at + 1);
}

/** Mittelkürzung: „A › … › D“ ab drei Stufen */
export function shortPath(names: string[]): string[] {
  return names.length > 2 ? [names[0]!, '…', names[names.length - 1]!] : names;
}

export const pathText = (chain: Pick<AreaDto, 'name'>[]) => chain.map((a) => a.name).join(' › ');

