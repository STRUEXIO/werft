/** Line comparison (LCS); for very long texts only the changed areas roughly */
export function diffLines(a: string[], b: string[]): { kind: 'same' | 'del' | 'add'; text: string }[] {
  // Separate the same beginning and end in advance (usual changes are local)
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) (endA--, endB--);
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const mid: { kind: 'same' | 'del' | 'add'; text: string }[] = [];
  if (x.length * y.length > 4_000_000) {
    mid.push(...x.map((text) => ({ kind: 'del' as const, text })), ...y.map((text) => ({ kind: 'add' as const, text })));
  } else {
    const n = x.length;
    const m = y.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) (mid.push({ kind: 'same', text: x[i]! }), i++, j++);
      else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) mid.push({ kind: 'del', text: x[i++]! });
      else mid.push({ kind: 'add', text: y[j++]! });
    }
    while (i < n) mid.push({ kind: 'del', text: x[i++]! });
    while (j < m) mid.push({ kind: 'add', text: y[j++]! });
  }
  return [...a.slice(0, start).map((text) => ({ kind: 'same' as const, text })), ...mid, ...a.slice(endA).map((text) => ({ kind: 'same' as const, text }))];
}
