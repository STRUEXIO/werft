import { hit } from '../../platform/ratelimit.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { aiModelsListInput, assistantAskInput, assistantSettingsInput, aiConfigInput, aiExtractInput, aiFormInput, aiMinutesInput, aiNoteSummaryInput, aiWriteInput, aiTasksInput, aiWeeklyInput, aiJournalInput, aiJournalRunInput, opIdSchema, aiPlanInput, aiPlanNoteInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, parseJson, requestLanguage, unprocessable } from '../../app/errors.js';
import { projectCtx, taskCtx } from '../tasks/routes.js';
import * as more from './more.js';
import { draftForm } from './forms.js';
import { write } from './write.js';
import { summarizeNote } from './note.js';
import { minutes } from './minutes.js';
import * as service from './service.js';
import * as assistant from './assistant.js';
import * as journal from './journal.js';
import { assessHealth } from './status.js';
import { agendaFor } from './agenda.js';
import { draftPlan, notePlan, workspaceAi } from './plan.js';
import { addMaterial, MATERIAL_MAX_BYTES } from './planMaterial.js';
import { journalResult } from './results.js';
import './files.js';
import './formEval.js';
import { requireWorkspace } from '../workspaces/policy.js';

/** F15 (ADR 0294): optional AI */
export const aiRoutes = new Hono<AppEnv>();

aiRoutes.get('/admin/integrations/ai', async (c) => c.json(await service.configDto(requireUser(c))));
aiRoutes.put('/admin/integrations/ai', async (c) => c.json(await service.setConfig(requireUser(c), await parseJson(c, aiConfigInput))));
aiRoutes.post('/admin/integrations/ai/models', async (c) => {
  const user = requireUser(c);
  await hit(`ai-models:${user.id}`, 20, 10 * 60_000);
  return c.json(await service.listConfigModels(user, await parseJson(c, aiModelsListInput)));
});
aiRoutes.delete('/admin/integrations/ai', async (c) => c.json(await service.removeConfig(requireUser(c), (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));

/** ADR 0319: assistant in the chat */
aiRoutes.get('/admin/assistant', async (c) => c.json(await assistant.settingsDto(requireUser(c))));
aiRoutes.put('/admin/assistant', async (c) => c.json(await assistant.setSettings(requireUser(c), await parseJson(c, assistantSettingsInput))));
aiRoutes.get('/assistant', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(await assistant.history(requireUser(c)));
});
aiRoutes.post('/assistant', async (c) => c.json(await assistant.ask(requireUser(c), await parseJson(c, assistantAskInput), requestLanguage(c))));
aiRoutes.delete('/assistant', async (c) => c.json(await assistant.clear(requireUser(c))));

aiRoutes.get('/projects/:pid/ai', async (c) => c.json(await service.status(await projectCtx(c, c.req.param('pid')))));
aiRoutes.post('/projects/:pid/ai/summary', async (c) => c.json(await service.summary(await projectCtx(c, c.req.param('pid')), requestLanguage(c))));
aiRoutes.post('/projects/:pid/ai/tasks', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, aiTasksInput);
  return c.json(await service.suggestTasks(ctx, input.goal, requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/extract', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, aiExtractInput);
  return c.json(await service.extractTasks(ctx, input.text, requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/form', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, aiFormInput);
  return c.json(await draftForm(ctx, input.description, requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/write', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await write(ctx, await parseJson(c, aiWriteInput), requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/note-summary', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await summarizeNote(ctx, await parseJson(c, aiNoteSummaryInput), requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/minutes', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await minutes(ctx, await parseJson(c, aiMinutesInput), requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/report', async (c) => c.json(await service.draftReport(await projectCtx(c, c.req.param('pid')), requestLanguage(c))));
/* ADR 0296: weekly draft by mail (for oneself) and task summary */
aiRoutes.get('/projects/:pid/ai/weekly', async (c) => c.json(await more.weeklyOf(await projectCtx(c, c.req.param('pid')))));
aiRoutes.put('/projects/:pid/ai/weekly', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, aiWeeklyInput);
  return c.json(await more.setWeekly(ctx, input.weekday));
});
/* ADR 0326: AI journal (day or week summaries) */
aiRoutes.get('/projects/:pid/ai/journal', async (c) => c.json(await journal.aiJournalOf(await projectCtx(c, c.req.param('pid')))));
aiRoutes.put('/projects/:pid/ai/journal', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await journal.setAiJournal(ctx, await parseJson(c, aiJournalInput)));
});
aiRoutes.post('/projects/:pid/ai/journal/run', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, aiJournalRunInput);
  return c.json({ written: await journal.runNow(ctx, input.period, requestLanguage(c)) });
});
aiRoutes.post('/tasks/:tid/ai/summary', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await more.taskSummary(ctx, taskId, requestLanguage(c)));
});

/* ADR 0329: more AI helpers */
aiRoutes.post('/projects/:pid/ai/health', async (c) => c.json(await assessHealth(await projectCtx(c, c.req.param('pid')), requestLanguage(c))));
aiRoutes.post('/projects/:pid/ai/agenda', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, z.object({ eventId: z.string().uuid(), hint: z.string().trim().max(500).optional() }).strict());
  return c.json(await agendaFor(ctx, input.eventId, input, requestLanguage(c)));
});
aiRoutes.post('/projects/:pid/ai/results/:rid/journal', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, z.object({ tasks: z.number().int().min(0).max(1000).optional() }).strict());
  return c.json(await journalResult(ctx, c.req.param('rid'), requestLanguage(c), input));
});
aiRoutes.get('/workspaces/:wid/ai', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json(await workspaceAi(c.req.param('wid')));
});
aiRoutes.post('/workspaces/:wid/ai/plan', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json(await draftPlan(user, c.req.param('wid'), await parseJson(c, aiPlanInput), requestLanguage(c)));
});
/** ADR 0336: attach a file to „Mit KI planen“ – raw upload, read once, only the text is kept (one day) */
aiRoutes.post('/workspaces/:wid/ai/plan/material', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  if (Number(c.req.header('content-length') ?? '0') > MATERIAL_MAX_BYTES) throw unprocessable('Die Datei ist zu groß (höchstens 15 MB).');
  let name = '';
  try {
    name = decodeURIComponent(c.req.header('x-file-name') ?? '').trim();
  } catch {
    throw badRequest('Ungültiger Dateiname.');
  }
  return c.json(await addMaterial(user, c.req.param('wid'), name, new Uint8Array(await c.req.arrayBuffer())), 201);
});
aiRoutes.post('/projects/:pid/ai/plan/note', async (c) => c.json(await notePlan(await projectCtx(c, c.req.param('pid')), await parseJson(c, aiPlanNoteInput), requestLanguage(c))));
