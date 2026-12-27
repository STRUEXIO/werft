import type { AgentUsageRow } from '@werft/contracts';

export function estimate(usage: Pick<AgentUsageRow, 'input' | 'output' | 'measured'>, input: string, output: string) {
  const price = (rate: string) => (/^\d{1,8}([.,]\d{1,8})?$/.test(rate.trim()) ? Number(rate.replace(',', '.')) : NaN);
  const amount = (usage.input * price(input) + usage.output * price(output)) / 1_000_000;
  return usage.measured && Number.isFinite(amount) ? amount : null;
}

export function totals(rows: AgentUsageRow[]) {
  return rows.reduce(
    (acc, r) => ({
      starts: acc.starts + r.starts,
      automatic: acc.automatic + r.automatic,
      revisions: acc.revisions + r.revisions,
      measured: acc.measured + r.measured,
      input: acc.input + r.input,
      output: acc.output + r.output,
    }),
    { starts: 0, automatic: 0, revisions: 0, measured: 0, input: 0, output: 0 }
  );
}
