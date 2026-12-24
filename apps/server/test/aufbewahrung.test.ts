import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Aufbewahrung von Eingangsvorgängen (E5, ADR 0090): abgeschlossene Vorgänge werden nach der Frist gekürzt –
 * Nachrichten, Anhänge und Absender weg, Betreff/Ergebnis/Verknüpfungen bleiben; Spam wird gelöscht; offene Vorgänge
 * und Projekte ohne Frist bleiben unberührt. Frist setzt nur die Leitung.
 */
dbDescribe('Aufbewahrung von Eingangsvorgängen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const create = async (subject: string) => {
    const id = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject, body: 'Persönliche Nachricht mit Telefonnummer 0123', senderName: 'Mara Muster', senderEmail: 'mara@familie.test' });
    return id;
  };
  const setState = async (id: string, state: string, result?: string) => {
    const v = (await as(ana).get(`/api/intake/${id}`)).data.item.version;
    return as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: v, patch: { state, ...(result ? { result } : {}) } });
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anfragen' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('Frist nur durch die Leitung; Kürzen nach Frist, Spam löschen, Offenes bleibt', async () => {
    expect((await as(ben).put(`/api/projects/${pid}/intake/retention`, { opId: op(), days: 30 })).status).toBe(403);
    expect((await as(ana).put(`/api/projects/${pid}/intake/retention`, { opId: op(), days: 10 })).status).toBe(400);
    expect((await as(ana).put(`/api/projects/${pid}/intake/retention`, { opId: op(), days: 90 })).data).toEqual({ days: 90, canEdit: true });
    expect((await as(ben).get(`/api/projects/${pid}/intake/retention`)).data).toEqual({ days: 90, canEdit: false });
    const closed = await create('Anfrage Workshop');
    const t = await as(ana).post(`/api/intake/${closed}/tasks`, { opId: op(), title: 'Workshop planen' });
    await setState(closed, 'closed', 'Termin vereinbart');
    const spam = await create('Gewinnspiel');
    await setState(spam, 'spam');
    const open = await create('Noch offen');
    // 0.316: Hinweise zu Mail-Vorgängen tragen Absendername/-adresse als Auszug
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db.insert(schema.notification).values({ id: randomUUID(), workspaceId: ws, projectId: pid, userId: ben.id, kind: 'intake', intakeId: closed, title: 'Anfrage Workshop', excerpt: 'mara@familie.test' } as typeof schema.notification.$inferInsert);
    const { purgeIntake } = await import('../src/modules/intake/service.js');
    // vor Ablauf: nichts
    expect(await purgeIntake(new Date(Date.now() + 89 * 86_400_000))).toEqual({ redacted: 0, deleted: 0 });
    const r = await purgeIntake(new Date(Date.now() + 91 * 86_400_000));
    expect(r).toEqual({ redacted: 1, deleted: 1 });
    const d = (await as(ana).get(`/api/intake/${closed}`)).data;
    expect(d.item).toMatchObject({ subject: 'Anfrage Workshop', result: 'Termin vereinbart', senderName: null, senderEmail: null });
    expect(d.item.redactedAt).toBeTruthy();
    expect(JSON.stringify(d)).not.toContain('Telefonnummer');
    expect(JSON.stringify(d)).not.toContain('mara@familie.test');
    // was daraus wurde, bleibt verknüpft
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=intake&id=${closed}`)).data.items as { id: string }[];
    expect(links.map((x) => x.id)).toContain(t.data.id ?? t.data.task?.id);
    expect((await as(ana).get(`/api/intake/${spam}`)).status).toBe(404);
    expect((await as(ana).get(`/api/intake/${open}`)).data.item.senderEmail).toBe('mara@familie.test');
    expect((await db.select({ e: schema.notification.excerpt }).from(schema.notification).where(eq(schema.notification.intakeId, closed))).map((x) => x.e)).toEqual([null]);
    // zweiter Lauf: idempotent
    expect(await purgeIntake(new Date(Date.now() + 92 * 86_400_000))).toEqual({ redacted: 0, deleted: 0 });
  });

  it('0.316: Migration bereinigt früher gekürzte Vorgänge (Quittung, Hinweis-Auszug)', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, sql } = await import('drizzle-orm');
    const { readFileSync } = await import('node:fs');
    const old = await create('Alte Anfrage');
    const keep = await create('Laufende Anfrage');
    await db.update(schema.intakeItem).set({ redactedAt: new Date('2026-11-01') }).where(eq(schema.intakeItem.id, old));
    await db.insert(schema.intakeReceipt).values([
      { workspaceId: ws, projectId: pid, source: 'form', externalId: randomUUID(), itemId: old, payload: { answers: { name: 'Mara Muster' } } },
      { workspaceId: ws, projectId: pid, source: 'form', externalId: randomUUID(), itemId: keep, payload: { answers: { name: 'Lea' } } },
    ]);
    await db.insert(schema.notification).values([old, keep].map((intakeId) => ({ id: randomUUID(), workspaceId: ws, projectId: pid, userId: ben.id, kind: 'intake', intakeId, title: 'x', excerpt: 'mara@familie.test' })) as (typeof schema.notification.$inferInsert)[]);
    const file = readFileSync(new URL('../drizzle/0154_intake_redaction_cleanup.sql', import.meta.url), 'utf8');
    for (const part of file.split('--> statement-breakpoint')) await db.execute(sql.raw(part));
    const receipts = await db.select({ item: schema.intakeReceipt.itemId, payload: schema.intakeReceipt.payload }).from(schema.intakeReceipt);
    expect(receipts.find((r) => r.item === old)?.payload).toBeNull();
    expect(receipts.find((r) => r.item === keep)?.payload).toEqual({ answers: { name: 'Lea' } });
    const notes = await db.select({ item: schema.notification.intakeId, e: schema.notification.excerpt }).from(schema.notification);
    expect(notes.find((n) => n.item === old)?.e).toBeNull();
    expect(notes.find((n) => n.item === keep)?.e).toBe('mara@familie.test');
  });
});
