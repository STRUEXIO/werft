import { Hono } from 'hono';
import { z } from 'zod';
import { createTimeRateInput, transferTimeCostsInput, updateTimeRateInput, createTimeEntryInput, daySchema, opIdSchema, releaseReportInput, timerStartInput, timerStopInput, updateTimeEntryInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import * as costs from './costs.js';
import * as across from './across.js';
import { myTimeSubmitInput, timeBillingInput, timeViewerInput } from '@werft/contracts';
import { requireUser } from '../../app/context.js';
import { requestLanguage } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db } from '../../platform/db/index.js';
import * as quota from './quota.js';

/** Zeit & Nachweise (ADR 0085) – eigene Zeiten; Leitung sieht alle und gibt frei */
export const timeRoutes = new Hono<AppEnv>();
const tctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.TimeCtx;
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);

timeRoutes.get('/projects/:pid/time', async (c) => c.json(await service.overview(await tctx(c), { from: c.req.query('from'), to: c.req.query('to'), taskId: c.req.query('task') })));
timeRoutes.post('/projects/:pid/time', async (c) => json(c, await service.createEntry(await tctx(c), await parseJson(c, createTimeEntryInput))));
timeRoutes.patch('/projects/:pid/time/:id', async (c) => json(c, await service.updateEntry(await tctx(c), c.req.param('id'), await parseJson(c, updateTimeEntryInput))));
timeRoutes.delete('/projects/:pid/time/:id', async (c) => json(c, await service.removeEntry(await tctx(c), c.req.param('id'), await parseJson(c, z.object({ opId: opIdSchema, reason: z.string().trim().max(500).optional() })))));
timeRoutes.post('/projects/:pid/time-submit', async (c) => json(c, await service.submitDrafts(await tctx(c), await parseJson(c, z.object({ opId: opIdSchema, from: daySchema, to: daySchema })))));
timeRoutes.post('/projects/:pid/timer/start', async (c) => json(c, await service.startTimer(await tctx(c), await parseJson(c, timerStartInput))));
timeRoutes.post('/projects/:pid/timer/stop', async (c) => json(c, await service.stopTimer(await tctx(c), await parseJson(c, timerStopInput))));
timeRoutes.post('/projects/:pid/time-reports', async (c) => json(c, await service.releaseReport(await tctx(c), await parseJson(c, releaseReportInput))));

/* ADR 0140: Stundensätze und Kostenübernahme (nur Leitung) */
timeRoutes.get('/projects/:pid/time-rates', async (c) => c.json({ items: await costs.listRates(await tctx(c)) }));
timeRoutes.post('/projects/:pid/time-rates', async (c) => json(c, await costs.createRate(await tctx(c), await parseJson(c, createTimeRateInput))));
timeRoutes.patch('/projects/:pid/time-rates/:id', async (c) => json(c, await costs.updateRate(await tctx(c), c.req.param('id'), await parseJson(c, updateTimeRateInput))));
timeRoutes.delete('/projects/:pid/time-rates/:id', async (c) => json(c, await costs.removeRate(await tctx(c), c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));
timeRoutes.get('/projects/:pid/time-costs/open', async (c) => c.json(await costs.openCosts(await tctx(c))));
timeRoutes.get('/projects/:pid/time-reports/:id/costs', async (c) => c.json(await costs.costPlan(await tctx(c), c.req.param('id'))));
timeRoutes.post('/projects/:pid/time-reports/:id/costs', async (c) => json(c, await costs.transferCosts(await tctx(c), c.req.param('id'), await parseJson(c, transferTimeCostsInput))));

/* ---------- F12 (ADR 0288): across projects ---------- */
timeRoutes.get('/projects/:pid/time-billing', async (c) => {
  const ctx = await tctx(c);
  return c.json({ ...(await across.getBilling(ctx)), suggestions: await across.billingSuggestions(ctx) });
});
timeRoutes.put('/projects/:pid/time-billing', async (c) => json(c, await across.setBilling(await tctx(c), await parseJson(c, timeBillingInput))));
/** ADR 0344: hour budget per month (leads), monthly report PDF, quotas across projects */
timeRoutes.get('/projects/:pid/time-quota', async (c) => c.json(await quota.status(await tctx(c), c.req.query('month'))));
timeRoutes.get('/projects/:pid/time-quota.pdf', async (c) => {
  const ctx = await tctx(c);
  const f = await quota.reportPdf(ctx, c.req.query('month'), c.req.query('notes') === '1');
  await audit(db, { action: 'export.time', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { format: 'pdf', month: c.req.query('month') ?? null } });
  return new Response(new Uint8Array(f.data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
});
timeRoutes.get('/workspaces/:ws/time-quotas', async (c) => c.json(await quota.quotas(requireUser(c), c.req.param('ws'), c.req.query('month'))));
timeRoutes.get('/me/time', async (c) => c.json(await across.myTime(requireUser(c), { from: c.req.query('from'), to: c.req.query('to') })));
timeRoutes.post('/me/time-submit', async (c) => json(c, await across.submitMyWeek(requireUser(c), await parseJson(c, myTimeSubmitInput))));
timeRoutes.get('/workspaces/:ws/time-evaluation', async (c) => {
  const q = { from: c.req.query('from'), to: c.req.query('to'), group: c.req.query('group'), customer: c.req.query('customer'), costCenter: c.req.query('costCenter'), state: c.req.query('state') };
  if (c.req.query('format') === 'csv') {
    const lang = requestLanguage(c);
    const body = await across.evaluationCsv(requireUser(c), c.req.param('ws'), q, lang);
    const name = `${lang === 'de' ? 'zeiten' : 'times'}-${q.from}-${q.to}.csv`;
    return c.body(body, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
  }
  return c.json(await across.evaluate(requireUser(c), c.req.param('ws'), q));
});
timeRoutes.get('/workspaces/:ws/time-viewers', async (c) => c.json({ items: await across.viewers(requireUser(c), c.req.param('ws')) }));
timeRoutes.put('/workspaces/:ws/time-viewers/:uid', async (c) => json(c, await across.setViewer(requireUser(c), c.req.param('ws'), c.req.param('uid'), true, (await parseJson(c, timeViewerInput)).opId)));
timeRoutes.delete('/workspaces/:ws/time-viewers/:uid', async (c) => json(c, await across.setViewer(requireUser(c), c.req.param('ws'), c.req.param('uid'), false, (await parseJson(c, timeViewerInput)).opId)));
