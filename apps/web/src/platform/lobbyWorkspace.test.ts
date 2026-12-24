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

describe('Arbeitsbereich der Lobby', () => {
  it('behält die Auswahl je Konto und gibt ausdrücklichen Links Vorrang', () => {
    rememberWorkspace('mara', 'second');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('second');
    expect(lobbyWorkspace(workspaces, 'lea')?.id).toBe('first');
    expect(lobbyWorkspace(workspaces)?.id).toBe('first');
    expect(lobbyWorkspace(workspaces, 'mara', 'first')?.id).toBe('first');
    rememberWorkspace('mara', 'first');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
  });
  it('überspringt unzugängliche Links und gespeicherte Arbeitsbereiche', () => {
    rememberWorkspace('mara', 'second');
    expect(lobbyWorkspace(workspaces, 'mara', 'deleted')?.id).toBe('second');
    expect(lobbyWorkspace([workspaces[0]!], 'mara')?.id).toBe('first');
    expect(lobbyWorkspace([], 'mara')).toBeUndefined();
    entries.set('werft.lobby.workspace.mara', { invalid: true });
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
  });
  it('behält bei gesperrtem Speicher die Auswahl für die Sitzung', () => {
    vi.mocked(storage.set).mockReturnValueOnce(false);
    rememberWorkspace('private', 'second');
    expect(lobbyWorkspace(workspaces, 'private')?.id).toBe('second');
    expect(lobbyWorkspace(workspaces, 'mara')?.id).toBe('first');
    // Wieder verfügbarer Speicher löst den vorübergehenden Zustand ab.
    rememberWorkspace('private', 'first');
    expect(lobbyWorkspace(workspaces, 'private')?.id).toBe('first');
  });
});
