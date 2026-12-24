import { describe, expect, it } from 'vitest';
import { gridTime, matchingTasks, plannedTaskIds } from './selection';
import type { PlanCandidate, PlanItem } from '@werft/domain';
describe('Gezielte Tagesplanung', () => {
  it('übernimmt die angezeigte Stelle im 5-Minuten-Raster und begrenzt Tagesränder', () => {
    const day = '2026-11-04', zone = 'Europe/Berlin';
    expect(new Date(gridTime(day, zone, (10 * 60 + 26) / 60 * 64)).toISOString()).toBe('2026-11-04T09:25:00.000Z');
    expect(new Date(gridTime(day, zone, -10)).toISOString()).toBe('2026-11-03T23:00:00.000Z');
    expect(new Date(gridTime(day, zone, 9999)).toISOString()).toBe('2026-11-04T22:55:00.000Z');
  });
  it('unterscheidet doppelte Uhrzeiten und berücksichtigt den kurzen Sommerzeittag', () => {
    expect(new Date(gridTime('2026-10-25', 'Europe/Berlin', 2.5 * 64)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(new Date(gridTime('2026-10-25', 'Europe/Berlin', 3.5 * 64)).toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(new Date(gridTime('2026-03-29', 'Europe/Berlin', 2.5 * 64)).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(new Date(gridTime('2026-03-29', 'Europe/Berlin', 9999)).toISOString()).toBe('2026-03-29T21:55:00.000Z');
  });
  const tasks: PlanCandidate[] = [
    { id:'a',title:'Angebot prüfen',contextId:'p1',context:'Kunde Nord',due:null,estimate:45,href:'/',active:true },
    { id:'b',title:'Rechnung prüfen',contextId:'p2',context:'Kunde Süd',due:null,estimate:null,href:'/',active:true },
    { id:'c',title:'Angebot erledigt',contextId:'p1',context:'Kunde Nord',due:null,estimate:null,href:'/',active:false },
  ];
  it('kombiniert Suche, Kontext und den Planungsfilter ohne erledigte Aufgaben', () => {
    const planned = new Set(['a']);
    expect(matchingTasks(tasks,'  NORD angebot  ','','all',planned).map(t=>t.id)).toEqual(['a']);
    expect(matchingTasks(tasks,'prüfen','p2','unplanned',planned).map(t=>t.id)).toEqual(['b']);
    expect(matchingTasks(tasks,'','p1','unplanned',planned)).toEqual([]);
    expect(matchingTasks(tasks,'','','planned',planned).map(t=>t.id)).toEqual(['a']);
  });
  it('zählt nur geplante/durchgeführte Aufgabenblöcke aus der angezeigten Zeitspanne', () => {
    const items = ['planned','performed','skipped','inactive'].map((state,n) => ({ block:{ taskId:String(n), state } })) as PlanItem[];
    expect([...plannedTaskIds(items)]).toEqual(['0','1']);
  });
});
