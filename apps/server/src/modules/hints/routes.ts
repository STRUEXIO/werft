import { Hono } from 'hono';
import { z } from 'zod';
import { displayInput, languageInput, opIdSchema, setHintInput } from '@werft/contracts';
import { eq } from 'drizzle-orm';
import { schema } from '../../platform/db/index.js';
import { notifyMeChanged } from '../../platform/events.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import * as service from './service.js';

/** Briefing „Arbeitsfreude“ AF08/AF10: persönliche Hinweis-Zustände */
export const hintRoutes = new Hono<AppEnv>();

hintRoutes.get('/me/hints', async (c) => c.json(await service.hints(db, requireUser(c).id)));

hintRoutes.put('/me/hints', async (c) => {
  const r = await service.setHint(requireUser(c), await parseJson(c, setHintInput));
  return c.json(r.body, r.status);
});

/** 0.151 (ADR 0153): persönliche Darstellung speichern – idempotent (gleicher Wert = gleiches Ergebnis) */
hintRoutes.put('/me/display', async (c) => {
  const user = requireUser(c);
  const parsed = await parseJson(c, displayInput);
  const { details, ...rest } = parsed;
  // ADR 0359: the answer looks like /me (without an empty `details`)
  // ADR 0360: `all` plus exceptions per kind (a side panel may be an exception to „all full screen“)
  const full = Object.fromEntries(Object.entries(details ?? {}).filter(([, v]) => v === 'full' || v === 'sheet'));
  const input = { ...rest, details: full };
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.userDisplay)
      .values({ userId: user.id, ...input })
      .onConflictDoUpdate({ target: schema.userDisplay.userId, set: { ...input, updatedAt: new Date() } });
    // andere offene Geräte laden „/me“ neu und übernehmen die Wahl
    await notifyMeChanged(tx, user.id);
  });
  // ADR 0373: `fit` is the default and stays out of the answer (like an empty `details`)
  const { width, ...shown } = rest;
  return c.json({ ...shown, ...(width === 'full' ? { width } : {}), ...(Object.keys(full).length ? { details: full } : {}) });
});

/** ADR 0244: personal language (interface and mails) – idempotent; other open devices reload `/me` */
hintRoutes.put('/me/language', async (c) => {
  const user = requireUser(c);
  const input = await parseJson(c, languageInput);
  await db.transaction(async (tx) => {
    await tx.update(schema.user).set({ language: input.language }).where(eq(schema.user.id, user.id));
    await notifyMeChanged(tx, user.id);
  });
  return c.json(input);
});

hintRoutes.post('/me/hints/reset', async (c) => {
  const r = await service.resetHints(requireUser(c), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});
