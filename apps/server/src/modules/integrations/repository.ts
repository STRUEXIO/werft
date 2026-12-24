import { eq } from 'drizzle-orm';
import { schema, type Tx } from '../../platform/db/index.js';
import type { db } from '../../platform/db/index.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Project of a webhook (access checks then `projectCtx` – foreign results 404) */
export async function projectIdOfWebhook(q: Tx | typeof db, id: string) {
  if (!uuid.test(id)) return null;
  const [r] = await q.select({ p: schema.projectWebhook.projectId }).from(schema.projectWebhook).where(eq(schema.projectWebhook.id, id));
  return r?.p ?? null;
}
