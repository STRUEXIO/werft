import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/modules/attachments/service.js', () => ({ getForDownload: vi.fn() }));
vi.mock('../src/platform/files.js', () => ({ open: vi.fn() }));
vi.mock('../src/platform/office.js', () => ({ officeExt: () => 'docx', maxBytes: () => 100, converter: () => 'test', sheetNames: () => null, toPdf: vi.fn() }));

beforeEach(async () => {
  vi.resetModules();
  const { getForDownload } = await import('../src/modules/attachments/service.js');
  vi.mocked(getForDownload).mockReset().mockImplementation(async (project, id) => project === 'allowed' ? { id, name: 'Test.docx', storageKey: id, size: 10 } as never : null);
  const { open } = await import('../src/platform/files.js');
  vi.mocked(open).mockReset().mockImplementation(async () => ({ stream: new Blob(['Office']).stream(), size: 6 }));
  const { toPdf } = await import('../src/platform/office.js');
  vi.mocked(toPdf).mockReset().mockResolvedValue({ ok: true, pdf: Buffer.from('%PDF-test'), pages: 1 });
});

it('simultaneous retrievals convert only once; cache does not release foreign attachments', async () => {
  const p = await import('../src/modules/attachments/preview.js');
  await Promise.all([p.previewOf('allowed', 'one'), p.previewOf('allowed', 'one')]);
  await p.idle();
  expect((await p.previewOf('allowed', 'one')).state).toBe('ready');
  expect((await import('../src/platform/office.js')).toPdf).toHaveBeenCalledTimes(1);
  await expect(p.pdfOf('foreign', 'one')).rejects.toMatchObject({ status: 404 });
});

it('limits waiting orders and processes them one after the other', async () => {
  const { toPdf } = await import('../src/platform/office.js');
  let finish!: () => void;
  vi.mocked(toPdf).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, pdf: Buffer.from('%PDF-test'), pages: 1 }); }));
  const p = await import('../src/modules/attachments/preview.js');
  for (let i = 0; i < 8; i++) await p.previewOf('allowed', String(i));
  await expect(p.previewOf('allowed', 'ninth')).rejects.toMatchObject({ status: 429 });
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(toPdf).toHaveBeenCalledTimes(1);
  finish(); await p.idle();
  expect(toPdf).toHaveBeenCalledTimes(8);
  expect((await p.previewOf('allowed', 'ninth')).state).toBe('pending');
  await p.idle();
});

it('Originals that are too large are not read; defective files have an error reason', async () => {
  const { getForDownload } = await import('../src/modules/attachments/service.js');
  vi.mocked(getForDownload).mockResolvedValueOnce({ name: 'Gross.docx', storageKey: 'big', size: 101 } as never);
  const p = await import('../src/modules/attachments/preview.js');
  await p.previewOf('allowed', 'big'); await p.idle();
  expect((await import('../src/platform/files.js')).open).not.toHaveBeenCalled();
  const { toPdf } = await import('../src/platform/office.js');
  vi.mocked(toPdf).mockResolvedValueOnce({ ok: false, reason: 'damaged' });
  await p.previewOf('allowed', 'bad'); await p.idle();
  expect(await p.previewOf('allowed', 'bad')).toMatchObject({ state: 'failed', reason: 'damaged' });
});
