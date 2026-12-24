import { describe, expect, it } from 'vitest';
import { offerUndo } from './undo.js';
import { currentToasts } from './toast.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('offerUndo (Abnahme 0.49 F01)', () => {
  it('nimmt „geändert“ samt Rückgängig zurück, wenn die Änderung abgelehnt wird', async () => {
    const done = Promise.reject(new Error('Konflikt'));
    done.catch(() => {});
    offerUndo('Termin geändert: heute', [{ done, revert: async () => null }]);
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: heute'))).toBe(true);
    await tick();
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: heute'))).toBe(false);
  });
  it('lässt die Rückmeldung bei Erfolg stehen', async () => {
    offerUndo('Termin geändert: morgen', [{ done: Promise.resolve({}), revert: async () => null }]);
    await tick();
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: morgen'))).toBe(true);
  });
});
