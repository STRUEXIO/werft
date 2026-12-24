/*
 * ADR 0344: hour budget per project and calendar month („Kontingent“) – for retainers of agencies, IT support and
 * law firms. Kept with the billing data by the project lead; leads see the traffic light and the monthly report, the
 * evaluation across projects lists all quotas in its scope. Counts every booking of the month (drafts included –
 * the work is done), separated by state. Crossing the warning threshold or 100 % notifies the leads once a month.
 */
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { QuotaLevel, TimeQuotaDto, TimeQuotasDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { PdfDoc } from '../../platform/pdf.js';
import { notify } from '../notifications/service.js';
import { defaultZone } from '../schedule/service.js';
import { billingOf, lines, scopeOf } from './across.js';
import type { TimeCtx } from './service.js';

const { timeEntry, project, projectMember } = schema;

export function monthOf(q: string | undefined): string {
  if (q === undefined || q === '') return todayIn(defaultZone()).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q)) throw badRequest('Monat ungültig.');
  return q;
}
export function bounds(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
export function levelOf(used: number, quota: number, alert: number): QuotaLevel {
  return used >= quota ? 'over' : used * 100 >= quota * alert ? 'alert' : 'ok';
}
const pct = (used: number, quota: number) => Math.round((used / quota) * 100);

function requireLead(ctx: TimeCtx) {
  if (ctx.role !== 'lead') throw forbidden('Das Kontingent sieht die Projektleitung.');
}

async function settingsOf(projectId: string) {
  const [p] = await db.select({ settings: project.settings, name: project.name, key: project.key }).from(project).where(eq(project.id, projectId));
  return p;
}

export async function status(ctx: TimeCtx, monthQ: string | undefined): Promise<TimeQuotaDto> {
  requireLead(ctx);
  const month = monthOf(monthQ);
  const p = await settingsOf(ctx.projectId);
  const b = billingOf(p?.settings);
  const { from, to } = bounds(month);
  const ls = await lines([ctx.projectId], from, to);
  const sum = (f: (l: (typeof ls)[number]) => boolean) => ls.filter(f).reduce((n, l) => n + l.minutes, 0);
  const used = sum(() => true);
  const group = (key: (l: (typeof ls)[number]) => string) => {
    const m = new Map<string, number>();
    for (const l of ls) m.set(key(l), (m.get(key(l)) ?? 0) + l.minutes);
    return [...m.entries()].map(([name, minutes]) => ({ name, minutes })).sort((a, b) => b.minutes - a.minutes);
  };
  const quota = b.quotaHours === null ? null : Math.round(b.quotaHours * 60);
  return {
    month,
    quotaMinutes: quota,
    alert: b.quotaAlert,
    usedMinutes: used,
    byState: { draft: sum((l) => l.state === 'draft'), submitted: sum((l) => l.state === 'submitted'), released: sum((l) => l.state === 'released') },
    percent: quota ? pct(used, quota) : null,
    level: quota ? levelOf(used, quota, b.quotaAlert) : null,
    byPerson: group((l) => l.userName ?? '—'),
    byActivity: group((l) => l.activity ?? '—'),
  };
}

/**
 * After a booking: did the month of `day` just cross the warning threshold or 100 %? Then tell the leads – once per
 * month and level (the marker lives with the billing data). Runs in the booking's transaction.
 */
export async function checkQuota(tx: Tx, ctx: TimeCtx, day: string) {
  const [p] = await tx.select({ settings: project.settings, name: project.name }).from(project).where(eq(project.id, ctx.projectId)).for('update');
  const b = billingOf(p?.settings);
  if (!p || b.quotaHours === null) return;
  const month = day.slice(0, 7);
  const { from, to } = bounds(month);
  const [r] = await tx.select({ n: sql<number>`coalesce(sum(${timeEntry.minutes}), 0)::int` }).from(timeEntry).where(and(eq(timeEntry.projectId, ctx.projectId), gte(timeEntry.day, from), lte(timeEntry.day, to)));
  const quota = Math.round(b.quotaHours * 60);
  const level = levelOf(r?.n ?? 0, quota, b.quotaAlert);
  if (level === 'ok') return;
  const seen = p.settings?.billing?.quotaNotified;
  if (seen && seen.month === month && (seen.level === 'over' || seen.level === level)) return;
  await tx.update(project).set({ settings: sql`jsonb_set(${project.settings}, '{billing,quotaNotified}', ${JSON.stringify({ month, level })}::jsonb)` }).where(eq(project.id, ctx.projectId));
  const leads = (await tx.select({ u: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.role, 'lead')))).map((x) => x.u);
  const hours = (m: number) => (m / 60).toLocaleString('de-DE', { maximumFractionDigits: 1 });
  const title = level === 'over' ? `Kontingent ${month} ausgeschöpft: ${p.name}` : `Kontingent ${month} zu ${b.quotaAlert} % genutzt: ${p.name}`;
  await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, kind: 'quota', actorId: null, title, excerpt: `${hours(r?.n ?? 0)} von ${hours(quota)} Stunden gebucht`, userIds: leads.filter((u) => u !== null) as string[] });
}

/** Quotas of all projects in the caller's evaluation scope (projects led, or all with the evaluation grant) */
export async function quotas(actor: SessionUser, workspaceId: string, monthQ: string | undefined): Promise<TimeQuotasDto> {
  const month = monthOf(monthQ);
  const { scope, projectIds } = await scopeOf(actor, workspaceId);
  if (!projectIds.length) return { month, scope, items: [] };
  const rows = await db.select({ id: project.id, name: project.name, key: project.key, settings: project.settings }).from(project).where(sql`${project.id} in (${sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
  const withQuota = rows.map((r) => ({ ...r, b: billingOf(r.settings) })).filter((r) => r.b.quotaHours !== null);
  const { from, to } = bounds(month);
  const ls = await lines(withQuota.map((r) => r.id), from, to);
  const items = withQuota.map((r) => {
    const quota = Math.round(r.b.quotaHours! * 60);
    const used = ls.filter((l) => l.projectId === r.id).reduce((n, l) => n + l.minutes, 0);
    return { projectId: r.id, projectName: r.name, projectKey: r.key, customer: r.b.customer, quotaMinutes: quota, usedMinutes: used, percent: pct(used, quota), level: levelOf(used, quota, r.b.quotaAlert) };
  });
  items.sort((a, b) => b.percent - a.percent || a.projectName.localeCompare(b.projectName, 'de'));
  return { month, scope, items };
}

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const h = (m: number) => `${(m / 60).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} h`;

/** Monthly report for the customer: budget, used, per person and activity, then every booking with task and note */
export async function reportPdf(ctx: TimeCtx, monthQ: string | undefined, withNotes: boolean) {
  requireLead(ctx);
  const s = await status(ctx, monthQ);
  const p = await settingsOf(ctx.projectId);
  const b = billingOf(p?.settings);
  const { from, to } = bounds(s.month);
  const rows = await db.execute(sql`
    select e.day::text as day, u.name as person, coalesce(t.title, e.task_label) as task, e.activity, e.note, e.minutes
    from time_entry e left join "user" u on u.id = e.user_id left join task t on t.id = e.task_id
    where e.project_id = ${ctx.projectId}::uuid and e.day between ${from} and ${to}
    order by e.day, u.name`) as unknown as { day: string; person: string | null; task: string | null; activity: string | null; note: string | null; minutes: number }[];
  const doc = new PdfDoc(`${p?.name ?? ''} · ${monthName(s.month)}`);
  doc.text(`Stundennachweis ${monthName(s.month)}`, { size: 18, bold: true, gap: 2 });
  doc.text([p?.name, b.customer ? `Kunde: ${b.customer}` : null].filter(Boolean).join(' · '), { gray: true, gap: 6 });
  if (s.quotaMinutes) doc.text(`Kontingent ${h(s.quotaMinutes)} · gebucht ${h(s.usedMinutes)} (${s.percent} %) · ${s.usedMinutes <= s.quotaMinutes ? `offen ${h(s.quotaMinutes - s.usedMinutes)}` : `darüber ${h(s.usedMinutes - s.quotaMinutes)}`}`, { bold: true, gap: 2 });
  else doc.text(`Gebucht ${h(s.usedMinutes)}`, { bold: true, gap: 2 });
  if (s.byState.draft) doc.text(`Davon ${h(s.byState.draft)} noch als Entwurf.`, { size: 9, gray: true });
  doc.space(6);
  const pair = (title: string, xs: { name: string; minutes: number }[]) => {
    doc.text(title, { size: 12, bold: true, gap: 2 });
    for (const x of xs) doc.row([{ text: x.name, x: doc.left + 3, width: 300 }, { text: h(x.minutes), x: doc.left + 310, width: 80 }], { pad: 1 });
    doc.space(6);
  };
  pair('Nach Person', s.byPerson);
  if (s.byActivity.some((x) => x.name !== '—')) pair('Nach Tätigkeit', s.byActivity);
  doc.text('Buchungen', { size: 12, bold: true, gap: 2 });
  const x0 = doc.left;
  doc.row([{ text: 'Tag', x: x0 + 3, width: 55, bold: true }, { text: 'Person', x: x0 + 60, width: 90, bold: true }, { text: withNotes ? 'Aufgabe · Tätigkeit · Notiz' : 'Aufgabe · Tätigkeit', x: x0 + 155, width: 300, bold: true }, { text: 'Zeit', x: x0 + 460, width: doc.width - 463, bold: true }], { fill: [0.92, 0.92, 0.92] });
  rows.forEach((r, i) => {
    const what = [r.task, r.activity, withNotes ? r.note : null].filter(Boolean).join(' · ') || '–';
    doc.row([{ text: `${r.day.slice(8, 10)}.${r.day.slice(5, 7)}.`, x: x0 + 3, width: 55 }, { text: r.person ?? '–', x: x0 + 60, width: 90 }, { text: what, x: x0 + 155, width: 300 }, { text: h(Number(r.minutes)), x: x0 + 460, width: doc.width - 463 }], i % 2 ? { fill: [0.97, 0.97, 0.97] } : {});
  });
  const name = `Stundennachweis ${p?.name ?? ''} ${s.month}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) + '.pdf';
  return { name, data: Buffer.from(doc.bytes({ title: `Stundennachweis ${monthName(s.month)}` })) };
}
