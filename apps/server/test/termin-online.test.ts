import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0231: Place and online participation separately (hybrid possible). http(s) links only; calendar
 * subscription with participation link; embedding and My day carry it; taking over old dates whose place was
 * only a link.
 */
dbDescribe('Dates: Place and online participation', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const teams = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_OWVh%40thread.v2/0?context=%7b%22Tid%22%3a%22a8a3%22%7d';

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Gremien' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs'] } });
  });

  it('hybrid: location and link stored separately; invalid link rejected; link removed', async () => {
    const id = randomUUID();
    const r = await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id, title: 'Vorstandssitzung', when: { allDay: true, startDay: '2027-02-10' }, location: 'Geschäftsstelle, Raum 2', onlineUrl: teams });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ location: 'Geschäftsstelle, Raum 2', onlineUrl: teams });
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'X', onlineUrl: 'Teams' })).status).toBe(400);
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'X', onlineUrl: 'javascript:alert(1)' })).status).toBe(400);
    const off = await as(ana).patch(`/api/events/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { onlineUrl: null } });
    expect(off.data).toMatchObject({ location: 'Geschäftsstelle, Raum 2', onlineUrl: null });
    await as(ana).patch(`/api/events/${id}`, { opId: op(), expectedVersion: off.data.version, patch: { onlineUrl: teams } });
  });

  it('Calendar subscription: Participation link in description and CONFERENCE; only online → Link also as a location', async () => {
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Nur online', when: { allDay: true, startDay: '2027-02-11' }, onlineUrl: 'https://meet.jit.si/vorstand' });
    const url = (await as(ana).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data.url;
    const ics = (await (await app.request(new URL(url).pathname)).text()).replace(/\r\n /g, '');
    expect(ics).toContain('LOCATION:Geschäftsstelle\\, Raum 2');
    expect(ics).toContain('CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO;LABEL=Microsoft Teams:https://teams.microsoft.com/');
    expect(ics).toContain('DESCRIPTION:Microsoft Teams – Online teilnehmen: https://teams.microsoft.com/');
    expect(ics).toContain('LOCATION:https://meet.jit.si/vorstand');
  });

  it('Embedding in Notes Calls the Link', async () => {
    const ev = (await as(ana).get(`/api/projects/${pid}/events`)).data.items.find((e: { title: string }) => e.title === 'Vorstandssitzung');
    const embed = (await as(ana).get(`/api/projects/${pid}/embeds/event/${ev.id}`)).data;
    expect(embed).toMatchObject({ kind: 'event', location: 'Geschäftsstelle, Raum 2', onlineUrl: teams });
  });

  it('Acceptance: Place that is just a link will remain online participation; Text locations', async () => {
    const { db } = await import('../src/platform/db/index.js');
    const a = randomUUID();
    const b = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: a, title: 'Alt mit Link', location: `  ${teams} ` });
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: b, title: 'Alt mit Text', location: 'Saal, siehe https://example.org' });
    const migration = readFileSync(new URL('../drizzle/0114_last_violations.sql', import.meta.url), 'utf8').split('--> statement-breakpoint')[1]!;
    await db.execute(sql.raw(migration));
    const items = (await as(ana).get(`/api/projects/${pid}/events`)).data.items as { id: string; location: string | null; onlineUrl: string | null }[];
    expect(items.find((x) => x.id === a)).toMatchObject({ location: null, onlineUrl: teams });
    expect(items.find((x) => x.id === b)).toMatchObject({ location: 'Saal, siehe https://example.org', onlineUrl: null });
  });
});
