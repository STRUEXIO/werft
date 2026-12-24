import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lobbyWorkspace, rememberWorkspace } from './lobbyWorkspace.js';
import { storage } from './storage.js';

const entries = new Map<string, unknown>();
vi.mock('./storage.js', () => ({ storage: {
  get: (key: string) => entries.get(key),
  set: vi.fn((key: string, value: unknown) => { entries.set(key, value); return true; }),
} }));
const workspaces = [{ id: 'first' }, { id: 'second' }];
beforeEach(() => { entries.clear(); vi.mocked(storage.set).mockClear(); });

describe('Working area of the lobby', () => {
  it('retains the selection per account and gives priority to explicit links', () => {
    rememberWorkspace('mara', 'second');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('second');
    expect(lobbyWorkspace(workspaces, 'lea')?.id).toBe('first');
    expect(lobbyWorkspace(workspaces)?.id).toBe('first');
    expect(lobbyWorkspace(workspaces, 'mara', 'first')?.id).toBe('first');
    rememberWorkspace('mara', 'first');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
  });
  it('Skips inaccessible links and stored workspaces', () => {
    rememberWorkspace('mara', 'second');
    expect(lobbyWorkspace(workspaces, 'mara', 'deleted')?.id).toBe('second');
    expect(lobbyWorkspace([workspaces[0]!], 'mara')?.id).toBe('first');
    expect(lobbyWorkspace([], 'mara')).toBeUndefined();
    entries.set('werft.lobby.workspace.mara', { invalid: true });
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
  });
  it('retains the selection for the session when the memory is locked', () => {
    vi.mocked(storage.set).mockReturnValueOnce(false);
    rememberWorkspace('private', 'second');
    expect(lobbyWorkspace(workspaces, 'private')?.id).toBe('second');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
    // Re-available memory replaces the temporary state.
    rememberWorkspace('private', 'first');
    expect(lobbyWorkspace(workspaces, 'private')?.id).toBe('first');
  });
});
