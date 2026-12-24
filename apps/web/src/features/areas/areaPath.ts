import type { AreaDto } from '@werft/contracts';

/** ADR 0232: Paths in the area tree (pure, without surface) */

/** Chain from the uppermost area to the area itself */
export function areaChain<A extends Pick<AreaDto, 'id' | 'name' | 'parentId'>>(areas: A[], id: string | null): A[] {
  const out: A[] = [];
  for (let a = id ? areas.find((x) => x.id === id) : undefined; a && out.length < 12; a = a.parentId ? areas.find((x) => x.id === a!.parentId) : undefined) {
    if (out.includes(a)) break;
    out.unshift(a);
  }
  return out;
}

/** Part of the chain below the selected area – empty if the content is in the selected area itself */
export function relativeChain(areas: AreaDto[], id: string | null, selected: string): AreaDto[] {
  const chain = areaChain(areas, id);
  const at = chain.findIndex((a) => a.id === selected);
  return at < 0 ? chain : chain.slice(at + 1);
}

/** Reduction in appropriations: ‘A ›... › D’ from three stages */
export function shortPath(names: string[]): string[] {
  return names.length > 2 ? [names[0]!, '…', names[names.length - 1]!] : names;
}

export const pathText = (chain: Pick<AreaDto, 'name'>[]) => chain.map((a) => a.name).join(' › ');

