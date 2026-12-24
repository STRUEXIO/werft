import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * 0.298.0 (ADR 0305): form fields mapped to task fields – due date, priority (by name), labels (by name) and custom
 * fields (text, number, date, select by option name, checkbox) come along when a task is created from the item.
 * Anything that does not fit is left out; `carry: false` takes nothing.
 */
dbDescribe('Forms: answers into task fields', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = () => client(app, ana.cookie);
  const pub = () => client(app);
  const labelIds: Record<string, string> = {};
  const ids = { text: randomUUID(), num: randomUUID(), sel: randomUUID(), box: randomUUID() };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    pid = (await as().post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Workshops' })).data.id;
    const p = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
    for (const name of ['Schule', 'Verein']) {
      const l = await as().post(`/api/projects/${pid}/labels`, { opId: op(), name, color: 'blue' });
      expect(l.status).toBe(201);
      labelIds[name] = l.data.id;
    }
    const field = (id: string, name: string, kind: string, extra = {}) => as().post(`/api/projects/${pid}/fields`, { opId: op(), id, name, kind, ...extra });
    expect((await field(ids.text, 'Einrichtung', 'text')).status).toBe(201);
    expect((await field(ids.num, 'Teilnehmende', 'number')).status).toBe(201);
    expect((await field(ids.sel, 'Format', 'select', { options: [{ id: 'vor', name: 'Vor Ort', color: 'green' }, { id: 'onl', name: 'Online', color: 'blue' }] })).status).toBe(201);
    expect((await field(ids.box, 'Material', 'checkbox')).status).toBe(201);
  });

  const fields = () => [
    { key: 'anliegen', label: 'Anliegen', kind: 'text', required: true, role: 'subject' },
    { key: 'einrichtung', label: 'Einrichtung', kind: 'text', required: false, task: `field:${ids.text}` },
    { key: 'termin', label: 'Wunschtermin', kind: 'date', required: false, task: 'due' },
    { key: 'dringlich', label: 'Dringlichkeit', kind: 'choice', required: false, options: ['Hoch', 'Niedrig', 'Egal'], task: 'priority' },
    { key: 'art', label: 'Art', kind: 'multi', required: false, options: ['Schule', 'Verein', 'Firma'], task: 'labels' },
    { key: 'anzahl', label: 'Anzahl', kind: 'number', required: false, task: `field:${ids.num}` },
    { key: 'format', label: 'Format', kind: 'choice', required: false, options: ['Online', 'Hybrid'], task: `field:${ids.sel}` },
    { key: 'material', label: 'Material gewünscht', kind: 'check', required: false, task: `field:${ids.box}` },
  ];

  async function submitted(answers: Record<string, unknown>) {
    const id = randomUUID();
    const f = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id, title: `Anfrage ${id.slice(0, 4)}`, fields: fields() });
    expect(f.status).toBe(201);
    const o = await as().patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    expect((await pub().post(`/api/f/${o.data.token}`, { submissionId: randomUUID(), answers })).status).toBe(201);
    const items = (await as().get(`/api/projects/${pid}/intake`)).data.items as { id: string; formId: string }[];
    return items.find((i) => i.formId === id)!.id;
  }

  it('structure: targets must fit the field kind and appear once', async () => {
    const st = async (fs: unknown[]) => (await as().post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'x', fields: fs })).status;
    expect(await st([{ key: 'a', label: 'A', kind: 'text', required: false, task: 'due' }])).toBe(400);
    expect(await st([{ key: 'a', label: 'A', kind: 'multi', required: false, options: ['x'], task: 'priority' }])).toBe(400);
    expect(await st([{ key: 'a', label: 'A', kind: 'file', required: false, task: `field:${ids.text}` }])).toBe(400);
    expect(await st([{ key: 'a', label: 'A', kind: 'date', required: false, task: 'due' }, { key: 'b', label: 'B', kind: 'date', required: false, task: 'due' }])).toBe(400);
    expect(await st([{ key: 'a', label: 'A', kind: 'text', required: false, task: 'title' }])).toBe(400);
  });

  it('mapped answers come along; unknown values are left out', async () => {
    const item = await submitted({ anliegen: 'Robotik-Workshop', einrichtung: 'Hebel-Gymnasium', termin: '2027-03-12', dringlich: 'Hoch', art: ['Schule', 'Firma'], anzahl: '24', format: 'Online', material: true });
    const t = await as().post(`/api/intake/${item}/tasks`, { opId: op(), title: 'Workshop planen' });
    expect(t.status).toBe(201);
    expect(t.data).toMatchObject({ dueDate: '2027-03-12', priority: 2 });
    expect(t.data.labelIds).toEqual([labelIds.Schule]);
    expect(t.data.fields).toEqual({ [ids.text]: 'Hebel-Gymnasium', [ids.num]: 24, [ids.sel]: 'onl', [ids.box]: true });

    const odd = await submitted({ anliegen: 'Unklar', dringlich: 'Egal', art: ['Firma'], format: 'Hybrid', anzahl: '3' });
    const t2 = await as().post(`/api/intake/${odd}/tasks`, { opId: op(), title: 'Klären' });
    expect(t2.status).toBe(201);
    expect(t2.data).toMatchObject({ dueDate: null, priority: null, labelIds: [] });
    expect(t2.data.fields).toEqual({ [ids.num]: 3 });
  });

  it('carry: false takes nothing over', async () => {
    const item = await submitted({ anliegen: 'Ohne', termin: '2027-01-05', dringlich: 'Niedrig' });
    const t = await as().post(`/api/intake/${item}/tasks`, { opId: op(), title: 'Ohne Übernahme', carry: false });
    expect(t.status).toBe(201);
    expect(t.data).toMatchObject({ dueDate: null, priority: null });
    expect(t.data.fields).toEqual({});
  });
});
