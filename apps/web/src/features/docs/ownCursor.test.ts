import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { selfTag } from './collab.js';
import { remoteOnly } from './PageEditor.js';

function peer(user: Record<string, unknown>) {
  const aw = new Awareness(new Y.Doc());
  aw.setLocalStateField('user', user);
  return aw;
}

describe('own cursor from other tabs/devices', () => {
  it('The cursor identifier is stable, differs by user and hides the user ID', () => {
    expect(selfTag('user-cursor-local')).toBe(selfTag('user-cursor-local'));
    expect(selfTag('user-cursor-local')).not.toBe(selfTag('user-cursor-peer'));
    expect(selfTag('user-cursor-local')).not.toContain('cursor-local');
  });

  it('Hide duplicate cursors from the same user while preserving other users’ cursors', () => {
    const me = selfTag('cursor-local');
    const local = new Awareness(new Y.Doc());
    const view = remoteOnly(local, () => null, me);
    view.setLocalStateField('user', { name: 'Testperson B', color: '#b91c1c' });
    expect((local.getLocalState() as { user: { self: string } }).user.self).toBe(me);

    const otherDevice = peer({ name: 'Testperson B', color: '#b91c1c', self: me });
    const colleague = peer({ name: 'Testperson A', color: '#1d4ed8', self: selfTag('cursor-peer') });
    for (const p of [otherDevice, colleague]) applyAwarenessUpdate(local, encodeAwarenessUpdate(p, [p.clientID]), 'remote');

    const shown = [...view.getStates().values()].map(st => (st as { user: { name: string } }).user.name);
    expect(shown.sort()).toEqual(['Testperson A', 'Testperson B']); // own local entry + colleague
    expect([...view.getStates().keys()]).not.toContain(otherDevice.clientID);
    expect(local.getStates().size).toBe(3); // True awareness remains unchanged
  });
});
