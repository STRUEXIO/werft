import { FORM_PREFILL_KINDS, type FormAnswer, type FormField } from '@werft/contracts';

/** ADR 0303: a section with `page` starts a new page; fields before the first page break form page 1 */
export function pagesOf(fields: FormField[]): FormField[][] {
  const out: FormField[][] = [[]];
  for (const f of fields) {
    if (f.kind === 'section' && f.page && out[out.length - 1]!.length) out.push([]);
    out[out.length - 1]!.push(f);
  }
  return out;
}

export const empty = (v: FormAnswer | undefined) => v === undefined || v === false || v === '' || (Array.isArray(v) && !v.length);

/** ADR 0303: values from `?key=value` only for fields marked `prefill`; choices only with a known option */
export function prefilled(fields: FormField[], search: string): Record<string, FormAnswer> {
  const q = new URLSearchParams(search);
  const out: Record<string, FormAnswer> = {};
  for (const f of fields) {
    if (!f.prefill || !FORM_PREFILL_KINDS.includes(f.kind)) continue;
    const v = q.get(f.key)?.trim().slice(0, 500);
    if (!v) continue;
    if (f.kind === 'choice' && !(f.options ?? []).includes(v)) continue;
    out[f.key] = v;
  }
  return out;
}
