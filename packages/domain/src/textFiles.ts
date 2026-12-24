export const TEXT_FILE_MAX_BYTES = 512 * 1024;
export type TextFileFormat = 'txt' | 'md';
export function textFileFormat(name: string, mime: string): TextFileFormat | null {
  if (!['text/plain', 'text/markdown', 'application/octet-stream'].includes(mime.toLowerCase().split(';')[0]!.trim())) return null;
  return /\.md$/i.test(name) ? 'md' : /\.txt$/i.test(name) ? 'txt' : null;
}
