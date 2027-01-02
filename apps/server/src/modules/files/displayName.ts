import { schema } from '../../platform/db/index.js';
import { sql } from 'drizzle-orm';

// Use the same label for matching and display. A hidden name must not act as a search oracle.
const protectedName = sql`(
  select (case provider.kind when 'onedrive' then 'Microsoft 365' when 'nextcloud' then 'Nextcloud' else 'Cloud' end)
    || ' · ' || left("file".id::text, 8) from file_version ref left join drive_service provider on provider.id::text = ref.remote->>'serviceId'
  where ref.id = "file".current_version_id and ref.remote is not null
  and (provider.kind is null or provider.kind in ('nextcloud', 'onedrive'))
)`;
export const displayFileName = sql<string>`coalesce(${protectedName}, "file".name)`;

const e = schema.event;
const sourceId = sql`case when ${e.type} = 'file.changed' then ${e.entityId}::text
  else ${e.payload}->>'fileId' end`;
// Once the file is purged its provider cannot be determined. Keep the action
// but never fall back to a possibly confidential historical name or excerpt.
const eventLabel = sql`case when ${e.type} in ('file.changed', 'file.comment.changed') then (
  select case when "file".id is null then '—' else ${protectedName} end
  from (values (1)) as anchor(n)
  left join "file" on "file".id = case when ${sourceId} ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    then (${sourceId})::uuid end
) end`;
export const displayActivity = sql`coalesce((select jsonb_build_object('action', ${e.meta}->>'action', 'name', label)
  from (select ${eventLabel} as label offset 0) labels where label is not null), ${e.meta})`;
export const activityText = sql`coalesce(${eventLabel}, concat_ws(' ', ${e.meta}->>'title', ${e.meta}->>'name', ${e.meta}->>'excerpt'))`;
