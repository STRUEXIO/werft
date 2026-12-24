import { describe, expect, it } from 'vitest';
import type { ProjectMemberDto } from '@werft/contracts';
import { toBody, toEditable } from './Collab.js';

const m = (userId: string, name: string) => ({ userId, name, email: '', role: 'member', version: 1 }) as ProjectMemberDto;
const members = [m('u1', 'Mia'), m('u2', 'Mia Mitglied'), m('u3', 'Jonas Weber')];

describe('Mentions in the Entry', () => {
  it('@Full name is mentioned – the longest name wins', () => {
    expect(toBody('Hallo @Mia Mitglied und @Mia!', members)).toBe('Hallo <@u2> und <@u1>!');
    expect(toBody('@Jonas Webers Idee', members)).toBe('@Jonas Webers Idee'); // No mention of the word, no mention of the word.
  });
  it('Back and forth lossless', () => {
    const body = 'Frage an <@u3>: passt das? <@unbekannt>';
    expect(toBody(toEditable(body, members), members)).toBe(body);
  });
});
