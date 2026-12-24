import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

// Mail input for this test file (before loading the configuration)
vi.hoisted(() => {
  process.env.IMAP_HOST = 'imap.invalid';
  process.env.IMAP_USER = 'eingang';
  process.env.IMAP_PASSWORD = 'x';
  process.env.WERFT_INTAKE_ADDRESS = 'eingang@werft.test';
});

type User = { cookie: string; id: string };
type Linked = { kind: string; id: string; title: string };

/**
 * Approval scenario C (ADR 0111): Service request via mail AND form → A process with work → task → conversation
 * with result → result file → roll-call approval → reply to the requester → completion. Checks the chain of
 * origin in both directions that nothing is duplicated and that external parties do not get project access.
 */
dbDescribe('Approval scenario C: Service request up to approval', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Management Service
  let ben: User; // Processed
  let kim: User; // decreases in name
  let pid: string;
  let address: string;
  const as = (u: User) => client(app, u.cookie);
  const ingest = async (raw: string) => (await import('../src/modules/intake/mail.js')).ingestMail(raw);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* all */
    }
  };
  const mail = (h: Record<string, string>, body: string) =>
    Object.entries({ 'MIME-Version': '1.0', 'Content-Type': 'text/plain; charset=utf-8', Date: new Date().toUTCString(), ...h })
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n') + `\r\n\r\n${body}\r\n`;
  const items = async () => (await as(ana).get(`/api/projects/${pid}/intake?state=`)).data.items as { id: string; subject: string; state: string; source: string; version: number }[];
  const links = async (u: User, path: string) => ((await as(u).get(path)).data.items as Linked[]).map((x) => `${x.kind}:${x.title}`).sort();
  const upload = (u: User, name: string, body: string) =>
    Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    kim = await inviteNewUser(app, admin, ws, 'kim@werft.test');
  });

  it('Construction from the template “Internal Service”: receipt, mail address, form – everything only after consciously switching on', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T50/install`, { opId: op(), name: 'IT-Service', anchors: {}, roles: { service: ben.id }, modules: ['formular'] });
    expect(r.status).toBe(201);
    pid = r.data.id;
    for (const u of [ben, kim]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: [...p.tools, 'files', 'talk', 'approvals'] } });
    // Form from template is draft, rule paused
    const forms = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items as { id: string; state: string; version: number; token: string | null }[];
    expect(forms.map((f) => f.state)).toEqual(['draft']);
    const rules = (await as(ana).get(`/api/projects/${pid}/automations`)).data.items as { state: string }[];
    expect(rules.every((x) => x.state === 'paused')).toBe(true);
    const open = await as(ana).patch(`/api/forms/${forms[0]!.id}`, { opId: op(), expectedVersion: forms[0]!.version, patch: { state: 'open' } });
    expect(open.status).toBe(200);
    address = (await as(ana).put(`/api/projects/${pid}/intake/channel`, { opId: op(), state: 'open' })).data.address;
    expect(address).toMatch(/^eingang\+/);
  });

  it('Mail and form of the same person → two tasks assigned to a task (no duplicate); external without project access', async () => {
    expect(await ingest(mail({ From: 'Paula Pfeiffer <paula@kunde.test>', To: address, Subject: 'Beamer im Saal 2 ohne Bild', 'Message-ID': '<c1@kunde.test>' }, 'Seit heute früh kein Bild am Beamer.'))).toBe('stored');
    const form = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items[0] as { token: string };
    const sub = await client(app).post(`/api/f/${form.token}`, { submissionId: randomUUID(), answers: { betreff: 'Beamer Saal 2', art: 'IT', beschreibung: 'Nachtrag: Kabel getauscht, weiter kein Bild.', email: 'paula@kunde.test' } });
    expect(sub.status).toBe(201);
    expect(sub.data.receipt).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const statusUrl = sub.data.status;
    expect(statusUrl).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const list = await items();
    expect(list.map((x) => x.source).sort()).toEqual(['form', 'mail']);
    const fromMail = list.find((x) => x.source === 'mail')!;
    const fromForm = list.find((x) => x.source === 'form')!;

    // Editing: task from the mail, assign form operation to the same task
    const t = await as(ben).post(`/api/intake/${fromMail.id}/tasks`, { opId: op(), title: 'Beamer Saal 2 reparieren' });
    expect(t.status).toBe(201);
    const taskId = t.data.task?.id ?? t.data.id;
    expect((await as(ben).post(`/api/intake/${fromMail.id}/tasks`, { opId: op(), title: 'nochmal' })).status).toBe(409); // already_derived
    expect((await as(ben).put(`/api/intake/${fromForm.id}/relations`, { opId: op(), to: { kind: 'task', id: taskId }, on: true })).status).toBe(200);
    const open = (await as(ben).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { id: string; title: string }[];
    expect(open.filter((x) => x.title.startsWith('Beamer'))).toHaveLength(1);
    const fromTask = await links(ben, `/api/projects/${pid}/links?kind=task&id=${taskId}`);
    expect(fromTask.filter((x) => x.startsWith('intake:'))).toHaveLength(2);
    expect((await items()).filter((x) => x.state === 'assigned')).toHaveLength(2);

    // Conversation on cause, result recorded, associated with the task
    const topicId = randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/topics`, { opId: op(), id: topicId, title: 'Ursache Beamer Saal 2', body: 'Lampe oder Kabel?' })).status).toBe(201);
    await as(kim).post(`/api/topics/${topicId}/posts`, { opId: op(), id: randomUUID(), body: 'Lampenstunden überschritten.' });
    expect((await as(ben).put(`/api/topics/${topicId}/result`, { opId: op(), text: 'Lampe getauscht, Bild wieder da.' })).status).toBe(200);
    expect((await as(ben).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'topic', id: topicId }, to: { kind: 'task', id: taskId }, on: true })).status).toBe(200);

    // Result file (checking log) at the task
    const up = await upload(ben, 'Pruefprotokoll-Saal2.txt', 'Bild ok, Lampe neu, 0 h.');
    expect(up.status).toBe(201);
    const fileId = up.data.file?.id ?? up.data.id;
    expect((await as(ben).put(`/api/files/${fileId}/links`, { opId: op(), taskId, on: true })).status).toBe(200);
    const chain = await links(ben, `/api/projects/${pid}/links?kind=task&id=${taskId}`);
    expect(chain).toEqual(expect.arrayContaining(['topic:Ursache Beamer Saal 2', 'file:Pruefprotokoll-Saal2.txt']));

    // Approval by Kim by name – only Kim decides
    const ask = await as(ben).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: fileId, approverId: kim.id, message: 'Bitte Prüfprotokoll abnehmen.' });
    expect(ask.status).toBe(201);
    expect((await as(ben).post(`/api/approvals/${ask.data.id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(403);
    const dec = await as(kim).post(`/api/approvals/${ask.data.id}/decide`, { opId: op(), decision: 'approved', comment: 'Passt.' });
    expect(dec.status).toBe(200);
    const appr = ((await as(ana).get(`/api/projects/${pid}/approvals?kind=file&id=${fileId}`)).data.items as { state: string; approverId: string; versionNumber: number; decidedAt: string | null }[])[0]!;
    expect(appr).toMatchObject({ state: 'approved', approverId: kim.id, versionNumber: 1 });
    expect(appr.decidedAt).not.toBeNull();

    // Response to the requester (mail thread) and conclusion
    const { sentMails } = await import('../src/platform/mail.js');
    sentMails.length = 0;
    expect((await as(ben).post(`/api/intake/${fromMail.id}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Der Beamer im Saal 2 funktioniert wieder.' })).status).toBe(201);
    await drain();
    const out = sentMails.find((m) => m.to === 'paula@kunde.test')!;
    expect(out.lines.join('\n')).toContain('funktioniert wieder');
    expect(out.lines.join('\n')).not.toMatch(/Lampenstunden|Ursache/); // No internal content
    const task = (await as(ben).get(`/api/tasks/${taskId}`)).data;
    expect((await as(ben).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: task.version, patch: { completed: true } })).status).toBe(200);
    for (const it0 of await items()) {
      const d = (await as(ben).get(`/api/intake/${it0.id}`)).data;
      expect((await as(ben).patch(`/api/intake/${it0.id}`, { opId: op(), expectedVersion: d.item.version, patch: { state: 'closed', result: 'Lampe getauscht' } })).status).toBe(200);
    }
    expect((await items()).every((x) => x.state === 'closed')).toBe(true);

    // Return: from task to task, file and approval remain connected
    expect(await links(ana, `/api/projects/${pid}/links?kind=intake&id=${fromMail.id}`)).toContain('task:Beamer Saal 2 reparieren');
    expect(await links(ana, `/api/projects/${pid}/links?kind=intake&id=${fromForm.id}`)).toContain('task:Beamer Saal 2 reparieren');
    const fileLinks = await links(ana, `/api/projects/${pid}/links?kind=file&id=${fileId}`);
    expect(fileLinks).toContain('task:Beamer Saal 2 reparieren');

    // Forms operation: Answer and internal note – the status page shows only the answer
    await as(ben).post(`/api/intake/${fromForm.id}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'Intern: Lampenstunden prüfen.' });
    await as(ben).post(`/api/intake/${fromForm.id}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Erledigt – Beamer läuft wieder.' });
    const token = String(statusUrl).split('/').pop();
    const pub = await client(app).get(`/api/status/${token}`);
    expect(pub.status).toBe(200);
    expect(JSON.stringify(pub.data)).toContain('Beamer läuft wieder');
    expect(JSON.stringify(pub.data)).not.toContain('Lampenstunden');
    expect(JSON.stringify(pub.data)).not.toMatch(/ben@werft|Ben/);
    // External: Status page for the form – shows answers, never internal content, and does not give project access
    expect((await client(app).get(`/api/projects/${pid}/snapshot`)).status).toBe(401);
  });
});
