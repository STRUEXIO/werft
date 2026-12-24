import { describe, expect, it } from 'vitest';
import type { ProjectMemberDto } from '@werft/contracts';
import { toBody, toEditable } from './Collab.js';

const m = (userId: string, name: string) => ({ userId, name, email: '', role: 'member', version: 1 }) as ProjectMemberDto;
const members = [m('u1', 'Mia'), m('u2', 'Mia Mitglied'), m('u3', 'Jonas Weber')];

describe('Erwähnungen in der Eingabe', () => {
  it('@Vollständiger Name wird zur Erwähnung – der längste Name gewinnt', () => {
    expect(toBody('Hallo @Mia Mitglied und @Mia!', members)).toBe('Hallo <@u2> und <@u1>!');
    expect(toBody('@Jonas Webers Idee', members)).toBe('@Jonas Webers Idee'); // kein Wortende → keine Erwähnung
  });
  it('hin und zurück verlustfrei', () => {
    const body = 'Frage an <@u3>: passt das? <@unbekannt>';
    expect(toBody(toEditable(body, members), members)).toBe(body);
  });
});
