import { describe, expect, it } from 'vitest';
import { descriptionIn, descriptionOut, type TodoTask } from '../src/modules/caldav/ical.js';

const url = 'https://werft.example/p/1?aufgabe=2';
const task = (description: string | null) => ({ description }) as TodoTask;

describe('Zuständige in der Beschreibung (ADR 0372)', () => {
  it('schreibt die Zeile über den Link und entfernt sie beim Zurückschreiben', () => {
    const out = descriptionOut(task('Für 40 Personen'), { uid: 'u', zone: 'Europe/Berlin', url, withDescription: true, assignees: ['Person A', 'Person B'] });
    expect(out).toBe(`Für 40 Personen\n\n👤 Person A, Person B\n${url}`);
    expect(descriptionIn(out, url)).toBe('Für 40 Personen');
    expect(descriptionIn(out.replace(/\n/g, '\r\n'), url)).toBe('Für 40 Personen');
  });
  it('ohne Text und ohne Zuständige', () => {
    const only = descriptionOut(task(null), { uid: 'u', zone: 'Europe/Berlin', url, withDescription: true, assignees: ['Person A'] });
    expect(only).toBe(`👤 Person A\n${url}`);
    expect(descriptionIn(only, url)).toBeNull();
    expect(descriptionOut(task('x'), { uid: 'u', zone: 'Europe/Berlin', url, withDescription: true })).toBe(`x\n\n${url}`);
    expect(descriptionIn(url, url)).toBeNull();
    expect(descriptionIn(`Neu vom Telefon\n\n${url}`, url)).toBe('Neu vom Telefon');
  });
});
