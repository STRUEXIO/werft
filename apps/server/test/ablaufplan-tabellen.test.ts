import { beforeAll, describe, expect, it } from 'vitest';
import { importRows, timeOf } from '../src/modules/runsheets/table.js';
import { readXlsx } from '../src/platform/xlsxRead.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

let n = 0;
const id = () => `i${++n}`;

describe('Ablaufplan aus Tabellen (ADR 0346)', () => {
  it('Zeiten in vielen Schreibweisen', () => {
    expect([timeOf('14:00'), timeOf('14.30'), timeOf('9 Uhr'), timeOf('1400'), timeOf('0.5'), timeOf('25:00'), timeOf('abc')]).toEqual([840, 870, 540, 840, 720, null, null]);
  });
  it('Überschriften erkennen, eigene Spalten, Dauer aus der nächsten Zeit, Abschnitte', () => {
    const r = importRows(
      [
        ['Uhrzeit', 'Programmpunkt', 'Gewerk', 'Ort', 'Licht'],
        ['', 'Trauung', '', '', ''],
        ['14:00', 'Einzug', 'Musik', 'Wiese', 'Spot an'],
        ['14:10', 'Freie Trauung', 'Rednerin', 'Wiese', ''],
        ['15:00', 'Sektempfang', 'Catering', 'Terrasse', 'warm'],
      ],
      [],
      id,
    );
    expect(r.columns.map((c) => c.name)).toEqual(['Licht']);
    expect(r.start).toBe('14:00');
    expect(r.rows.map((x) => [x.kind, x.title, x.minutes, x.fixed])).toEqual([
      ['section', 'Trauung', 0, null],
      ['item', 'Einzug', 10, '14:00'],
      ['item', 'Freie Trauung', 50, '14:10'],
      ['item', 'Sektempfang', 15, '15:00'],
    ]);
    expect(r.rows[1]!.extra[r.columns[0]!.id]).toBe('Spot an');
  });
  it('mit Dauer: Zeit nur fest, wenn so markiert', () => {
    const r = importRows([['Beginn', 'Dauer', 'Fest', 'Titel'], ['18:00', '30', 'ja', 'Empfang'], ['', '45 min', '', 'Essen']], [], id);
    expect(r.rows.map((x) => [x.minutes, x.fixed])).toEqual([[30, '18:00'], [45, null]]);
  });
});

dbDescribe('Ablaufplan Import und Export', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, sid: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'regie@werft.test');
    const p = (await c().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Gala' })).data;
    pid = p.id;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    sid = (await c().post(`/api/projects/${pid}/runsheets`, { opId: op(), title: 'Galaabend', day: '2027-03-06', start: '09:00' })).data.id;
  });
  const upload = (body: string | Uint8Array, name: string, mode: string) =>
    app.request(`/api/runsheets/${sid}/import?opId=${op()}&mode=${mode}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream' }, body: (typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body)) as unknown as BodyInit });

  it('CSV importieren (ersetzen), eigene Spalte, Beginn aus der Datei', async () => {
    const r = await upload('Zeit;Programmpunkt;Wer;Ton\n19:00;Einlass;Location;Playlist A\n19:30;Begrüßung;Moderation;Funk 1\n', 'gala.csv', 'replace');
    expect(r.status).toBe(200);
    const d = (await r.json()) as { sheet: { start: string; rows: unknown[]; columns: { name: string }[] }; imported: number };
    expect(d.imported).toBe(2);
    expect(d.sheet.start).toBe('19:00');
    expect(d.sheet.columns.map((x) => x.name)).toEqual(['Ton']);
  });

  it('Excel exportieren und wieder anhängen (gleiche Spalten)', async () => {
    const x = await app.request(`/api/runsheets/${sid}/export.xlsx`, { headers: { cookie: ana.cookie } });
    expect(x.status).toBe(200);
    const data = new Uint8Array(await x.arrayBuffer());
    const sheet = readXlsx(data)[0]!;
    expect(sheet.rows[0]).toEqual(['Art', 'Beginn', 'Ende', 'Dauer (min)', 'Fest', 'Programmpunkt', 'Wer', 'Ort', 'Ansage', 'Ton']);
    const r = await upload(data, 'gala.xlsx', 'append');
    const d = (await r.json()) as { sheet: { rows: { title: string; extra: Record<string, string> }[]; columns: { id: string; name: string }[] } };
    expect(d.sheet.rows.map((y) => y.title)).toEqual(['Einlass', 'Begrüßung', 'Einlass', 'Begrüßung']);
    expect(d.sheet.columns).toHaveLength(1);
    expect(d.sheet.rows[3]!.extra[d.sheet.columns[0]!.id]).toBe('Funk 1');
    const csv = await app.request(`/api/runsheets/${sid}/export.csv`, { headers: { cookie: ana.cookie } });
    expect((await csv.text()).split('\r\n')[1]).toContain('Einlass');
  });

  it('leere Datei abgelehnt', async () => {
    expect((await upload('\n\n', 'leer.csv', 'append')).status).toBe(422);
  });
});
