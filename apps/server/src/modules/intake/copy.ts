import { eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0064: Forms come when duplicating / as a template only as draft with new address with – never open, never
 * with submissions. processes, messages and deliveries (real requests, people) are never copied.
 */
export async function copyForms(run: CopyRun) {
  const rows = (await run.tx.select().from(schema.intakeForm).where(eq(schema.intakeForm.projectId, run.from))).filter((f) => run.access.sees(f.areaId));
  if (!rows.length) return;
  for (const f of rows) run.maps.form.set(f.id, randomUUID());
  await run.tx.insert(schema.intakeForm).values(
    rows.map((f) => ({
      id: run.maps.form.get(f.id)!,
      workspaceId: run.workspaceId,
      projectId: run.to,
      areaId: mapArea(run, f.areaId),
      title: f.title,
      intro: f.intro,
      fields: f.fields,
      confirm: f.confirm,
      verifyEmail: f.verifyEmail,
      submissionLimit: f.submissionLimit,
      limitText: f.limitText,
      // 0.315: the waiting list (ADR 0314) belongs to the form setting
      waitlist: f.waitlist,
      challenge: f.challenge,
      embedOrigins: f.embedOrigins,
      state: 'draft' as const,
      token: randomBytes(18).toString('base64url'),
      createdBy: run.actorId,
    })),
  );
}
