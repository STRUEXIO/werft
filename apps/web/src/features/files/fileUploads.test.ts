import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileDto } from '@werft/contracts';
const mocks = vi.hoisted(() => ({ get: vi.fn(), upsert: vi.fn(), toast: vi.fn() }));
vi.mock('../../i18n/deLazy.js', () => ({}));
vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot() }));
vi.mock('../../platform/queries.js', () => ({
  keys: { config: ['config'], files: (p: string, f: string | null) => [p, f] },
  queryClient: { getQueryData: mocks.get, invalidateQueries: vi.fn() },
}));
vi.mock('../../platform/realtime.js', () => ({ patchLive: vi.fn(), upsertFile: mocks.upsert, upsertFolder: vi.fn() }));
vi.mock('../../platform/toast.js', () => ({ toast: mocks.toast }));
vi.mock('../../platform/sync.js', () => ({ outbox: { register: vi.fn() } }));
vi.mock('../../platform/derive.js', () => ({ resendWithSafeList: vi.fn(), safeListHandled: vi.fn() }));
vi.mock('../../platform/api.js', () => {
  let id = 0;
  return { api: {}, ApiError: class extends Error {}, newOpId: () => String(++id), newUuid: () => String(++id) };
});
class Upload {
  static sent: Upload[] = [];
  static active = 0;
  static peak = 0;
  upload = { onprogress: null as null | ((e: unknown) => void) };
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  ontimeout?: () => void;
  status = 0;
  responseText = '';
  url = '';
  file!: File;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader() {}
  send(file: File) { this.file = file; Upload.sent.push(this); Upload.active++; Upload.peak = Math.max(Upload.peak, Upload.active); }
  complete(status = 201, body: unknown = { file: { id: this.file.name, name: this.file.name, versionNumber: 1 } }) {
    Upload.active--; this.status = status; this.responseText = JSON.stringify(body); this.onload?.();
  }
  fail() { Upload.active--; this.onerror?.(); }
}
const files = (n: number) => Array.from({ length: n }, (_, i) => ({ name: 'Bild-'+i+'.jpg', size: 100, type: 'image/jpeg' } as File));
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  Upload.sent = []; Upload.active = 0; Upload.peak = 0;
  vi.stubGlobal('XMLHttpRequest', Upload);
});
describe('Upload-Warteschlange der Ablage', () => {
  it('arbeitet 50 Dateien mit höchstens drei gleichzeitigen Uploads vollständig ab', async () => {
    const m = await import('./fileActions.js');
    m.uploadFiles('p', null, files(50));
    expect(Upload.sent).toHaveLength(3);
    expect(m.useFileUploads('p').filter(x => x.state === 'queued')).toHaveLength(47);
    for (let i = 0; i < 50; i++) Upload.sent[i]!.complete();
    expect(Upload.peak).toBe(3);
    expect(Upload.sent).toHaveLength(50);
    expect(mocks.upsert).toHaveBeenCalledTimes(50);
    expect(m.useFileUploads('p')).toEqual([]);
  });
  it('begrenzt auch zusätzliche Stapel, Wiederholungen und Konfliktantworten; Fehler geben Plätze frei', async () => {
    const m = await import('./fileActions.js');
    m.uploadFiles('p', null, files(5));
    m.uploadFiles('other', 'folder', files(2));
    const first = m.useFileUploads('p')[0]!;
    Upload.sent[0]!.fail();
    expect(Upload.sent).toHaveLength(4);
    m.retryUpload(first.key); m.retryUpload(first.key);
    expect(Upload.sent).toHaveLength(4);
    Upload.sent[1]!.complete(409, { code: 'same_name', current: { name: 'Bild-1.jpg', versionNumber: 1 } });
    expect(Upload.sent).toHaveLength(5);
    const conflict = m.useFileUploads('p').find(x => x.state === 'ask')!;
    m.answerUpload(conflict.key, 'new'); m.answerUpload(conflict.key, 'new');
    for (let i = 2; i < Upload.sent.length; i++) Upload.sent[i]!.complete();
    expect(Upload.peak).toBe(3);
    expect(Upload.sent.filter(x => x.url.includes('same=new'))).toHaveLength(1);
    expect(Upload.sent.filter(x => x.url === Upload.sent[0]!.url)).toHaveLength(2);
    expect(m.useFileUploads('p')).toEqual([]);
    expect(m.useFileUploads('other')).toEqual([]);
  });
  it('wartende Dateien lassen sich entfernen; Größenlimit und vorhandene Namen starten keinen Request', async () => {
    const m = await import('./fileActions.js');
    mocks.get.mockImplementation((key: unknown[]) => key[0] === 'config' ? { maxUploadBytes: 200 } : { files: [] });
    m.uploadFiles('p', null, files(5));
    const queued = m.useFileUploads('p').find(x => x.state === 'queued')!;
    m.dismissUpload(queued.key);
    m.uploadFiles('p', null, [{ name: 'gross.jpg', size: 201 } as File]);
    mocks.get.mockImplementation((key: unknown[]) => key[0] === 'config' ? { maxUploadBytes: 200 } : { files: [{ id: 'old', name: 'vorhanden.jpg' } as FileDto] });
    m.uploadFiles('p', null, [{ name: 'vorhanden.jpg', size: 100 } as File]);
    for (let i = 0; i < Upload.sent.length; i++) Upload.sent[i]!.complete();
    expect(Upload.sent).toHaveLength(4);
    expect(m.useFileUploads('p').map(x => x.state).sort()).toEqual(['ask', 'failed']);
    expect(Upload.sent.some(x => x.file.name === queued.file.name)).toBe(false);
  });
});

