// Let the browser download manager stream to disk and handle cancellation.
export function downloadRecord(id: string) {
  const link = document.createElement('a');
  link.href = `/api/projects/${encodeURIComponent(id)}/file-record.zip`;
  link.download = `Werft-${id}.zip`;
  link.click();
}
