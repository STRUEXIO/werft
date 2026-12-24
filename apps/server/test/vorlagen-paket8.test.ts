import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type Ev = { title: string; startDay: string | null; endDay: string | null; startTime: string | null };
type Task = { title: string; dueDate: string | null };

/** ADR 0234: Template Package 8 – Regional Competition (two days), General Assembly, Financing End */
dbDescribe('Template packet 8', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  const as = () => client(app, ana.cookie);
  const today = todayIn('Europe/Berlin');
  const install = async (key: string, anchors: Record<string, string>) => {
    const r = await as().post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), name: key, anchors, roles: {}, modules: [] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const pid = r.data.id as string;
    return {
      events: (await as().get(`/api/projects/${pid}/events`)).data.items as Ev[],
      tasks: (await as().get(`/api/projects/${pid}/tasks?state=open`)).data.items as Task[],
    };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it('T62: Judgment on the first day, ceremony on the second day, handover one week after', async () => {
    const tag1 = addDays(today, 300);
    const { events, tasks } = await install('T62', { wettbewerb: tag1, landeswettbewerb: addDays(tag1, 40) });
    expect(events.find((e) => e.title === 'Jurysitzung')).toMatchObject({ startDay: tag1, startTime: '16:30' });
    expect(events.find((e) => e.title === 'Feierstunde mit Preisverleihung')).toMatchObject({ startDay: addDays(tag1, 1) });
    expect(tasks.find((t) => t.title === 'Infos zu Ständen und Technik an die Landesebene geben')!.dueDate).toBe(addDays(tag1, 7));
  });

  it('T63: Invitation before the statutory deadline, registration under the Protocol', async () => {
    const mv = addDays(today, 120);
    const { tasks } = await install('T63', { versammlung: mv });
    const due = (t: string) => tasks.find((x) => x.title === t)!.dueDate!;
    expect(due('Einladung fristgerecht verschicken')).toBe(addDays(mv, -28));
    expect(due('Änderungen beim Vereinsregister anmelden') > due('Protokoll schreiben und unterschreiben lassen')).toBe(true);
  });

  it('T65 multi-day: Modul supplements multi-day event until the last day', async () => {
    const start = addDays(today, 90);
    const r = await as().post(`/api/workspaces/${ws}/blueprints/T65/install`, { opId: op(), name: 'Fortbildung', anchors: { fortbildung: start, 'letzter-tag': addDays(start, 2) }, roles: {}, modules: ['mehrtaegig'] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const events = (await as().get(`/api/projects/${r.data.id}/events`)).data.items as Ev[];
    expect(events.find((e) => e.title === 'Fortbildung (mehrtägig)')).toMatchObject({ startDay: start, endDay: addDays(start, 2) });
  });

  it('T69: four sessions in the course of the year, preparation on the date', async () => {
    const beginn = addDays(today, 40);
    const { events, tasks } = await install('T69', { jahresbeginn: beginn, mv: addDays(beginn, 100) });
    expect(events.filter((e) => e.title.startsWith('Vorstandssitzung'))).toHaveLength(4);
    expect(events.find((e) => e.title === 'Vorstandssitzung 4')).toMatchObject({ startDay: addDays(beginn, 320), startTime: '17:00' });
    expect(tasks.find((t) => t.title.startsWith('Sitzung 3 vorbereiten'))!.dueDate).toBe(addDays(beginn, 240));
  });

  it('T66: Project end dates and deadlines for proof', async () => {
    const ende = addDays(today, 100);
    const frist = addDays(ende, 180);
    const { tasks } = await install('T66', { projektende: ende, nachweisfrist: frist });
    expect(tasks.find((t) => t.title === 'Verwendungsnachweis unterschreiben und einreichen')!.dueDate).toBe(addDays(frist, -3));
    expect(tasks.find((t) => t.title === 'Letzten Mittelabruf stellen')!.dueDate).toBe(addDays(ende, -30));
  });
});
