import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * 0.296.0 (ADR 0303): sections and pages (no answer), required consent, prefill flag, quota with its own text –
 * checked on opening, on upload and under the form lock when a submission is accepted (also after email confirmation).
 */
dbDescribe('Forms: sections, consent, prefill, quota', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = () => client(app, ana.cookie);
  const pub = () => client(app);
  const fields = [
    { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name', prefill: true },
    { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: true, role: 'email' },
    { key: 'ablauf', label: 'Ablauf', kind: 'section', required: false, page: true, help: 'Fragen zum Tag' },
    { key: 'kurs', label: 'Kurs', kind: 'choice', required: true, options: ['A', 'B'], prefill: true },
    { key: 'foto', label: 'Fotos sind in Ordnung', kind: 'consent', required: true },
  ];
  async function openForm(title: string, extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const f = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id, title, fields, ...extra });
    expect(f.status).toBe(201);
    const o = await as().patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    expect(o.status).toBe(200);
    return o.data as { id: string; token: string; version: number; limit: number | null; limitText: string };
  }
  const send = (token: string, answers: Record<string, unknown>) => pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ferienkurse' })).data.id;
    const p = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('structure: sections are no inputs, consent is always required, page break and prefill only where allowed', async () => {
    const st = async (fs: unknown[]) => (await as().post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'x', fields: fs })).status;
    const name = { key: 'n', label: 'N', kind: 'text', required: false };
    expect(await st([name, { key: 's', label: 'S', kind: 'section', required: true }])).toBe(400);
    expect(await st([name, { key: 's', label: 'S', kind: 'section', required: false, role: 'subject' }])).toBe(400);
    expect(await st([name, { key: 'c', label: 'C', kind: 'consent', required: false }])).toBe(400);
    expect(await st([{ ...name, page: true }])).toBe(400);
    expect(await st([{ key: 'l', label: 'L', kind: 'long', required: false, prefill: true }])).toBe(400);
    expect(await st([{ key: 's', label: 'S', kind: 'section', required: false }])).toBe(400);
    expect(await st([{ key: 's', label: 'S', kind: 'section', required: false, page: true }, { ...name, prefill: true }])).toBe(201);
  });

  it('sections carry no answer; consent must be given and appears as yes', async () => {
    const f = await openForm('Anmeldung Sommerkurs');
    const pubForm = await pub().get(`/api/f/${f.token}`);
    expect(pubForm.data.fields.map((x: { kind: string }) => x.kind)).toContain('section');
    expect(pubForm.data.left).toBeUndefined();
    const no = await send(f.token, { name: 'Lea', email: 'lea@example.test', kurs: 'A', foto: false, ablauf: 'eingeschmuggelt' });
    expect(no.status).toBe(422);
    expect(Object.keys(no.data.fieldErrors)).toEqual(['foto']);
    const ok = await send(f.token, { name: 'Lea', email: 'lea@example.test', kurs: 'A', foto: true, ablauf: 'eingeschmuggelt' });
    expect(ok.status).toBe(201);
    const items = (await as().get(`/api/projects/${pid}/intake`)).data.items as { id: string; formId: string }[];
    const body = (await as().get(`/api/intake/${items.find((i) => i.formId === f.id)!.id}`)).data.messages[0].body as string;
    expect(body).toContain('Fotos sind in Ordnung: ja');
    expect(body).not.toContain('Ablauf');
    expect(body).not.toContain('eingeschmuggelt');
  });

  it('quota: places left, closes itself with its own text, repeat of an accepted submission keeps its receipt', async () => {
    const f = await openForm('Workshop (2 Plätze)', { limit: 2, limitText: 'Leider ausgebucht – nächster Termin im Herbst.' });
    expect(f).toMatchObject({ limit: 2, limitText: 'Leider ausgebucht – nächster Termin im Herbst.' });
    expect((await pub().get(`/api/f/${f.token}`)).data.left).toBe(2);
    const a = { name: 'A', email: 'a@example.test', kurs: 'A', foto: true };
    const sid = randomUUID();
    const first = await pub().post(`/api/f/${f.token}`, { submissionId: sid, answers: a });
    expect(first.status).toBe(201);
    expect((await pub().get(`/api/f/${f.token}`)).data.left).toBe(1);
    expect((await send(f.token, { ...a, name: 'B', email: 'b@example.test' })).status).toBe(201);
    const closed = await pub().get(`/api/f/${f.token}`);
    expect(closed.status).toBe(410);
    expect(closed.data).toMatchObject({ code: 'form_full', message: 'Leider ausgebucht – nächster Termin im Herbst.' });
    const third = await send(f.token, { ...a, name: 'C', email: 'c@example.test' });
    expect(third.status).toBe(410);
    expect(third.data.code).toBe('form_full');
    // the person already accepted sees their receipt again (no error, no second item)
    const again = await pub().post(`/api/f/${f.token}`, { submissionId: sid, answers: a });
    expect(again.data.receipt).toBe(first.data.receipt);
    // raising the limit reopens the form
    const cur = (await as().get(`/api/projects/${pid}/forms`)).data.items.find((x: { id: string }) => x.id === f.id);
    expect(cur.submissions).toBe(2);
    const up = await as().patch(`/api/forms/${f.id}`, { opId: op(), expectedVersion: cur.version, patch: { limit: 3 } });
    expect(up.status).toBe(200);
    expect((await pub().get(`/api/f/${f.token}`)).data.left).toBe(1);
  });

  it('quota with email confirmation: no mail once full, confirming after the last place was taken is refused', async () => {
    const f = await openForm('Exkursion (1 Platz)', { limit: 1, verifyEmail: true });
    const p1 = await send(f.token, { name: 'A', email: 'a@example.test', kurs: 'B', foto: true });
    const p2 = await send(f.token, { name: 'B', email: 'b@example.test', kurs: 'B', foto: true });
    expect(p1.data.pending && p2.data.pending).toBe(true);
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* send confirmation mails */
    }
    const { sentMails } = await import('../src/platform/mail.js');
    const link = (to: string) => [...sentMails].reverse().find((x) => x.to === to && x.button?.url.includes('/f/bestaetigen/'))!.button!.url.split('/f/bestaetigen/')[1]!;
    const l1 = link('a@example.test');
    const l2 = link('b@example.test');
    expect((await pub().post(`/api/f/confirm/${l1}`, {})).status).toBeLessThan(300);
    const late = await pub().post(`/api/f/confirm/${l2}`, {});
    expect(late.status).toBe(410);
    expect(late.data.code).toBe('form_full');
    // full now: a new submission gets no confirmation mail
    const before = sentMails.length;
    expect((await send(f.token, { name: 'C', email: 'c@example.test', kurs: 'B', foto: true })).status).toBe(410);
    while (await runOneJob()) {
      /* nothing queued */
    }
    expect(sentMails.length).toBe(before);
  });
});
