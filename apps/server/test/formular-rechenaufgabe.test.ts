import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.317 (ADR 0317): optional computing task (ALTCHA protocol) on public forms – signed, form-bound, used once */
dbDescribe('Formular-Rechenaufgabe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const pub = () => client(app);
  const fields = [{ key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' }];
  const solve = (c: { challenge: string; salt: string; signature: string; maxnumber: number; algorithm: string }) => {
    for (let n = 0; n <= c.maxnumber; n++) {
      if (createHash('sha256').update(c.salt + n).digest('hex') === c.challenge) return Buffer.from(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature })).toString('base64');
    }
    throw new Error('unsolved');
  };
  const openForm = async (extra: object = {}) => {
    const id = randomUUID();
    const f = (await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id, title: 'Anmeldung', fields, ...extra })).data;
    return (await as(ana).patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.version, patch: { state: 'open' } })).data as { id: string; token: string; challenge: boolean; version: number };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Workshop' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('mit Rechenaufgabe: ohne/falsch/doppelt abgelehnt, gelöst angenommen, Wiederholung behält die Quittung', async () => {
    const f = await openForm({ challenge: true });
    expect(f.challenge).toBe(true);
    expect((await pub().get(`/api/f/${f.token}`)).data.challenge).toBe(true);
    const c = (await pub().get(`/api/f/${f.token}/challenge`)).data;
    expect(c).toMatchObject({ algorithm: 'SHA-256', maxnumber: expect.any(Number) });
    const send = (altcha?: string, submissionId = randomUUID(), name = 'Anna') => pub().post(`/api/f/${f.token}`, { submissionId, answers: { name }, ...(altcha ? { altcha } : {}) });
    const none = await send();
    expect(none.status).toBe(422);
    expect(none.data.code).toBe('challenge');
    const wrong = JSON.parse(Buffer.from(solve(c), 'base64').toString());
    expect((await send(Buffer.from(JSON.stringify({ ...wrong, number: wrong.number + 1 })).toString('base64'))).status).toBe(422);
    const altcha = solve(c);
    const sid = randomUUID();
    const ok = await send(altcha, sid);
    expect(ok.status).toBe(201);
    expect(ok.data.receipt).toBeTruthy();
    // Netzwerk-Wiederholung derselben Einreichung: dieselbe Quittung
    expect((await send(altcha, sid)).data.receipt).toBe(ok.data.receipt);
    // dieselbe Lösung für eine neue Einreichung: verbraucht
    expect((await send(altcha, randomUUID(), 'Ben')).data.code).toBe('challenge');
    // Lösung gilt nur für ihr Formular
    const other = await openForm({ challenge: true });
    const c2 = (await pub().get(`/api/f/${other.token}/challenge`)).data;
    expect((await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { name: 'Cem' }, altcha: solve(c2) })).data.code).toBe('challenge');
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { senderName: string }[];
    expect(items.map((x) => x.senderName)).toEqual(['Anna']);
  });

  it('ohne Rechenaufgabe: keine Aufgabe, Einreichung wie bisher; Ablauf und Aufräumen', async () => {
    const f = await openForm();
    expect((await pub().get(`/api/f/${f.token}`)).data.challenge).toBeUndefined();
    expect((await pub().get(`/api/f/${f.token}/challenge`)).status).toBe(404);
    expect((await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { name: 'Dora' } })).status).toBe(201);
    const { createChallenge, verifySolution } = await import('../src/platform/altcha.js');
    const old = createChallenge(f.id, Date.now() - 60 * 60_000);
    expect(verifySolution(solve(old), f.id)).toEqual({ ok: false, reason: 'expired' });
    const { db, schema } = await import('../src/platform/db/index.js');
    await db.insert(schema.formChallengeUsed).values({ challenge: 'x'.repeat(64), expiresAt: new Date(Date.now() - 1000) });
    const { purgeIntake } = await import('../src/modules/intake/service.js');
    await purgeIntake();
    expect((await db.select().from(schema.formChallengeUsed)).some((r) => r.challenge === 'x'.repeat(64))).toBe(false);
  });
});
