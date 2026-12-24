import { beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { defaultPlanPrefs, planAddDays, planLocal } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Persönliche Tagesplanung: Besitzer, Versionen und Konflikte', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let alice: { cookie: string; id: string };
  let bob: { cookie: string; id: string };
  const day = planAddDays(planLocal(Date.now(), 'UTC').day, 3),
    to = planAddDays(day, 1);
  const url = `/api/me/planning?from=${day}&to=${to}&zone=UTC`;
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    alice = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'planner-a@werft.test');
    bob = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'planner-b@werft.test');
  });
  const block = () => ({
    opId: op(),
    id: randomUUID(),
    expectedVersion: 0,
    taskId: null,
    title: 'Privater Fokus',
    kind: 'focus',
    start: day + 'T09:00:00Z',
    end: day + 'T10:00:00Z',
    zone: 'UTC',
    state: 'planned',
  });
  it('funktioniert ohne Projekt und verlangt bestätigte Arbeitszeiten', async () => {
    const c = client(app, alice.cookie);
    const r = await c.get(url);
    expect(r.status).toBe(200);
    expect(r.data.days[0].availability).toBe('notConfigured');
    expect(r.data.days[0].gaps).toEqual([]);
    const { version, ...prefs } = defaultPlanPrefs('UTC');
    expect(
      (await c.put('/api/me/planning/prefs', { ...prefs, opId: op(), expectedVersion: version, confirmed: true }))
        .status,
    ).toBe(200);
  });
  it('macht wiederholtes Speichern idempotent und private Blöcke unsichtbar für andere', async () => {
    const c = client(app, alice.cookie),
      b = block();
    expect((await c.put('/api/me/planning/blocks/' + b.id, b)).status).toBe(200);
    expect((await c.put('/api/me/planning/blocks/' + b.id, b)).status).toBe(200);
    expect((await c.get(url)).data.items.filter((i: { id: string }) => i.id === b.id)).toHaveLength(1);
    expect(JSON.stringify((await client(app, bob.cookie).get(url)).data)).not.toContain('Privater Fokus');
    expect(
      (await client(app, bob.cookie).put('/api/me/planning/blocks/' + b.id, { ...b, opId: op(), expectedVersion: 1 }))
        .status,
    ).toBe(409);
  });
  it('fordert eine an den aktuellen Stand gebundene Konfliktbestätigung', async () => {
    const c = client(app, alice.cookie),
      b = block();
    const preview = await c.post('/api/me/planning/preview', b);
    expect(preview.data.conflicts.length).toBeGreaterThan(0);
    expect((await c.put('/api/me/planning/blocks/' + b.id, b)).status).toBe(409);
    const altered = { ...b, end: day + 'T11:00:00Z', confirmation: preview.data.confirmation };
    expect((await c.put('/api/me/planning/blocks/' + b.id, altered)).status).toBe(409);
    expect(
      (await c.put('/api/me/planning/blocks/' + b.id, { ...b, confirmation: preview.data.confirmation })).status,
    ).toBe(200);
  });
  it('akzeptiert keine fremden Ursprünge oder zu großen Lesefenster', async () => {
    const r = await app.request('/api/me/planning/sync', {
      method: 'POST',
      headers: { cookie: alice.cookie, origin: 'https://other.example', 'content-type': 'application/json' },
      body: JSON.stringify({ from: day, to, zone: 'UTC' }),
    });
    expect(r.status).toBe(403);
    expect(
      (await client(app, alice.cookie).get(`/api/me/planning?from=${day}&to=${planAddDays(day, 30)}&zone=UTC`)).status,
    ).toBe(400);
  });
});
