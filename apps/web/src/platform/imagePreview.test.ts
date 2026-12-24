import { expect, it } from 'vitest';
import { imagePreviewUrl } from './imagePreview.js';
it('behält Fassung und Parameter bei und beschränkt Größen auf interne Bildwege', () => {
  expect(imagePreviewUrl('/api/files/id/download?v=7', 320)).toBe('/api/files/id/download?v=7&size=320&inline=1');
  expect(imagePreviewUrl('/api/files/id/download?version=old&size=320', 1280)).toBe('/api/files/id/download?version=old&size=1280&inline=1');
  expect(imagePreviewUrl('/api/attachments/id?inline=1', 320)).toBe('/api/attachments/id?inline=1&size=320');
  expect(imagePreviewUrl('/api/doc-assets/id', 1280)).toBe('/api/doc-assets/id?size=1280&inline=1');
  for (const url of ['https://example.org/image.jpg', 'data:image/png;base64,abc', '/api/files/id/preview.pdf', '/api/attachments/id/preview']) expect(imagePreviewUrl(url, 320)).toBe(url);
});

