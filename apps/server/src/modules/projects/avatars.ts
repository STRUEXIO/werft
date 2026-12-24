/** Profilbilder bleiben auf der eigenen Instanz und außerhalb der JSON-Snapshots. */
export function memberAvatarUrl(projectId: string, userId: string | null, image: string | null, updatedAt: Date | null): string | null {
  return userId && image && updatedAt
    ? `/api/projects/${projectId}/members/${encodeURIComponent(userId)}/avatar?v=${updatedAt.getTime()}`
    : null;
}
