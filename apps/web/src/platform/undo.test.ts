import { describe, expect, it } from 'vitest';
import { offerUndo } from './undo.js';
import { currentToasts } from './toast.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('offerUndo (approval 0.49 F01)', () => {
  it('Takes back “modified” with undoing if the change is rejected', async () => {
    const done = Promise.reject(new Error('Konflikt'));
    done.catch(() => {});
    offerUndo('Termin geändert: heute', [{ done, revert: async () => null }]);
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: heute'))).toBe(true);
    await tick();
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: heute'))).toBe(false);
  });
  it('Then, the feedback is successful.', async () => {
    offerUndo('Termin geändert: morgen', [{ done: Promise.resolve({}), revert: async () => null }]);
    await tick();
    expect(currentToasts().some((x) => x.text.startsWith('Termin geändert: morgen'))).toBe(true);
  });
});
