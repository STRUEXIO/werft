import { Hono } from 'hono';
import { z } from 'zod';
import { planAddDays, planLocal } from '@werft/domain';
import { plannerAuth, plannerUser, plannerUrl, plannerRate, type AppEnv } from './bridge.js';
import {
  blockInput,
  connectInput,
  connectionInput,
  deleteInput,
  oauthInput,
  planDay,
  planZone,
  prefsInput,
  sourceInput,
} from './input.js';
import { PlanningError, planningFail } from './security.js';
import * as service from './service.js';

export const planning = new Hono<AppEnv>();
planning.onError((err, c) => {
  if (err instanceof PlanningError)
    return c.json(
      { code: err.code, message: err.message, error: err.message, current: err.current },
      err.status as 400,
    );
  if (err instanceof z.ZodError)
    return c.json(
      {
        code: 'invalid_input',
        message: 'Bitte die Eingaben prüfen.',
        error: 'Bitte die Eingaben prüfen.',
        issues: err.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  throw err;
});
// State + PKCE + same account session: prevents allocation of a third party calendar account by login CSRF.
planning.use('/me/planning/oauth/callback', plannerAuth);
planning.get('/me/planning/oauth/callback', async (c) => {
  try {
    await service.finishOAuth(plannerUser(c), c.req.query('state') ?? '', c.req.query('code') ?? '');
    return c.html(
      '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kalender verbunden</title><body><h1>Kalenderkonto verbunden</h1><p>Du kannst dieses Fenster schließen und in der App die gewünschten Kalender einschalten.</p></body></html>',
    );
  } catch {
    return c.html(
      '<!doctype html><html lang="de"><meta charset="utf-8"><title>Kalenderverbindung</title><body><h1>Kalender konnte nicht verbunden werden</h1><p>Die Anmeldung wurde abgebrochen, ist abgelaufen oder das Konto ist bereits verbunden. Bitte zur App zurückkehren und erneut versuchen.</p></body></html>',
      400,
    );
  }
});
planning.use('/me/planning/*', plannerAuth);
planning.use('/me/planning', plannerAuth);
planning.use('/me/planning/*', async (c, next) => {
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(plannerUrl).origin)
      planningFail('invalid_origin', 'Diese Anfrage kommt nicht von dieser App.', 403);
    if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json'))
      planningFail('invalid_input', 'JSON erwartet.', 415);
    await plannerRate(plannerUser(c));
  }
  await next();
});
const range = z
  .object({ from: planDay, to: planDay, zone: planZone })
  .refine(
    (r) => r.to > r.from && Date.parse(r.to) - Date.parse(r.from) <= 8 * 86400000,
    'Bitte höchstens eine Woche auswählen.',
  );
function validRange(input: unknown) {
  const r = range.parse(input),
    today = planLocal(Date.now(), r.zone).day;
  if (r.from < planAddDays(today, -365) || r.to > planAddDays(today, 366))
    planningFail('range_limit', 'Bitte einen Zeitraum innerhalb eines Jahres wählen.');
  return r;
}
planning.get('/me/planning', async (c) => {
  const r = validRange(c.req.query());
  c.header('cache-control', 'no-store');
  return c.json(await service.timeline(plannerUser(c), r.from, r.to, r.zone));
});
planning.post('/me/planning/preview', async (c) =>
  c.json(await service.previewBlock(plannerUser(c), blockInput.parse(await c.req.json()))),
);
planning.put('/me/planning/blocks/:id', async (c) => {
  const b = blockInput.parse(await c.req.json());
  if (b.id !== c.req.param('id')) planningFail('invalid_input', 'Blockkennung stimmt nicht überein.');
  return c.json(await service.saveBlock(plannerUser(c), b));
});
planning.delete('/me/planning/blocks/:id', async (c) => {
  const b = deleteInput.parse(await c.req.json());
  return c.json(
    await service.removeBlock(plannerUser(c), z.uuid().parse(c.req.param('id')), b.opId, b.expectedVersion),
  );
});
planning.put('/me/planning/prefs', async (c) =>
  c.json(await service.savePrefs(plannerUser(c), prefsInput.parse(await c.req.json()))),
);
planning.post('/me/planning/connections', async (c) =>
  c.json(await service.connectCalendar(plannerUser(c), connectInput.parse(await c.req.json())), 201),
);
planning.put('/me/planning/connections/:id', async (c) =>
  c.json(
    await service.updateConnection(
      plannerUser(c),
      z.uuid().parse(c.req.param('id')),
      connectionInput.parse(await c.req.json()),
    ),
  ),
);
planning.delete('/me/planning/connections/:id', async (c) => {
  const b = deleteInput.parse(await c.req.json());
  return c.json(
    await service.disconnectCalendar(plannerUser(c), z.uuid().parse(c.req.param('id')), b.opId, b.expectedVersion),
  );
});
planning.put('/me/planning/sources/:id', async (c) =>
  c.json(
    await service.updateSource(
      plannerUser(c),
      z.uuid().parse(c.req.param('id')),
      sourceInput.parse(await c.req.json()),
    ),
  ),
);
planning.post('/me/planning/sync', async (c) => {
  const r = validRange(await c.req.json());
  return c.json(await service.requestSync(plannerUser(c), r.from, r.to));
});
planning.get('/me/planning/connections/:id/oauth', async (c) => {
  c.header('cache-control', 'no-store');
  return c.json(await service.calendarApplication(plannerUser(c), z.uuid().parse(c.req.param('id'))));
});
planning.post('/me/planning/oauth', async (c) =>
  c.json(await service.startOAuth(plannerUser(c), oauthInput.parse(await c.req.json()))),
);
