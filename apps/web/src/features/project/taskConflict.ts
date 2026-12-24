/** JSONB responses can reorder object keys; array order and actual value changes remain significant. */
export function sameTaskValue(a: unknown, b: unknown): boolean {
  const canonical = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  return JSON.stringify(a ?? null, canonical) === JSON.stringify(b ?? null, canonical);
}
