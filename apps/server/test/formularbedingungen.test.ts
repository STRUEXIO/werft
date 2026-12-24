import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Conditional form fields (G03, ADR 0092): field appears only if a suitable earlier response; hidden fields are
 * never mandatory, never saved response (even if the browser sends them anyway); chains; structure is checked
 * when saving.
 */
dbDescribe('Conditional form fields', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = () => client(app, ana.cookie);
  const pub = () => client(app);
  const fields = [
    { key: 'thema', label: 'Thema', kind: 'text', required: true, role: 'subject' },
    { key: 'art', label: 'Anfrage als', kind: 'choice', required: true, options: ['Privatperson', 'Schule'] },
    { key: 'schule', label: 'Name der Schule', kind: 'text', required: true, showIf: { key: 'art', values: ['Schule'] } },
    { key: 'rechnung', label: 'Rechnung an die Schule', kind: 'check', required: false, showIf: { key: 'art', values: ['Schule'] } },
    { key: 'kst', label: 'Kostenstelle', kind: 'text', required: true, showIf: { key: 'rechnung', values: ['true'] } },
  ];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshops' })).data.id;
    const p = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('Structure: Condition only on previous selection/tick boxes with existing value', async () => {
    const bad = async (fs: unknown[]) => (await as().post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'x', fields: fs })).status;
    expect(await bad([{ key: 'a', label: 'A', kind: 'text', required: false, showIf: { key: 'b', values: ['x'] } }, { key: 'b', label: 'B', kind: 'choice', required: false, options: ['x'] }])).toBe(400);
    expect(await bad([{ key: 'a', label: 'A', kind: 'text', required: false }, { key: 'b', label: 'B', kind: 'text', required: false, showIf: { key: 'a', values: ['x'] } }])).toBe(400);
    expect(await bad([{ key: 'a', label: 'A', kind: 'choice', required: false, options: ['x'] }, { key: 'b', label: 'B', kind: 'text', required: false, showIf: { key: 'a', values: ['y'] } }])).toBe(400);
  });

  it('Duty only when visible; hidden is not stored; chains', async () => {
    const fid = randomUUID();
    const f = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id: fid, title: 'Workshop anfragen', fields });
    expect(f.status).toBe(201);
    await as().patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    const token = f.data.token;
    expect((await pub().get(`/api/f/${token}`)).data.fields[2].showIf).toEqual({ key: 'art', values: ['Schule'] });
    // Private person: school name not mandatory; values of hidden fields sent along with the school name are omitted
    const s1 = await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { thema: 'Robotik', art: 'Privatperson', schule: 'Geheim-Gymnasium', rechnung: true, kst: '4711' } });
    expect(s1.status).toBe(201);
    // School: school name mandatory; bill ticked → Cost center mandatory
    const s2 = await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { thema: 'Coding', art: 'Schule', rechnung: true } });
    expect(s2.status).toBe(422);
    expect(Object.keys(s2.data.fieldErrors).sort()).toEqual(['kst', 'schule']);
    const s3 = await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { thema: 'Coding', art: 'Schule', schule: 'Gesamtschule Nord', rechnung: false, kst: 'alt' } });
    expect(s3.status).toBe(201);
    const items = (await as().get(`/api/projects/${pid}/intake`)).data.items as { id: string; subject: string }[];
    const body = async (subject: string) => (await as().get(`/api/intake/${items.find((x) => x.subject === subject)!.id}`)).data.messages[0].body as string;
    const b1 = await body('Robotik');
    expect(b1).toContain('Anfrage als: Privatperson');
    expect(b1).not.toContain('Geheim-Gymnasium');
    expect(b1).not.toContain('4711');
    expect(b1).not.toContain('Rechnung');
    const b3 = await body('Coding');
    expect(b3).toContain('Name der Schule: Gesamtschule Nord');
    expect(b3).toContain('Rechnung an die Schule: nein');
    expect(b3).not.toContain('Kostenstelle');
  });
});
