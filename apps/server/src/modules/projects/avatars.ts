/** Profile images remain on your own instance and outside of the JSON snapshots. */
export function memberAvatarUrl(projectId: string, userId: string | null, image: string | null, updatedAt: Date | null): string | null {
  return userId && image && updatedAt
    ? `/api/projects/${projectId}/members/${encodeURIComponent(userId)}/avatar?v=${updatedAt.getTime()}`
    : null;
}
