/**
 * 0.158 (ADR 0164): Intentionally preloaded. When pointing, focusing or tapping a tool change, the target
 * module and its small first question are prepared – at most two speculative preparations at the same time,
 * each one every 30 seconds at most, nothing in data saving mode. No files, previews or entire stocks.
 */
type Prep = (projectId: string) => Array<Promise<unknown>>;
const preps = new Map<string, Prep>();
const recent = new Map<string, number>();
let active = 0;
export const MAX_SPECULATIVE = 2;

export function registerPrepare(tool: string, fn: Prep) {
  preps.set(tool, fn);
}

export function saveData(): boolean {
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

export function prepare(tool: string, projectId: string) {
  const fn = preps.get(tool);
  if (!fn || saveData() || active >= MAX_SPECULATIVE) return;
  const key = `${projectId}:${tool}`;
  const now = Date.now();
  if (now - (recent.get(key) ?? 0) < 30_000) return;
  recent.set(key, now);
  active++;
  void Promise.allSettled(fn(projectId)).finally(() => active--);
}
