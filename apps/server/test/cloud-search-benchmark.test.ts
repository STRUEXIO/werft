import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { dbDescribe, resetDatabase } from './helpers.js';

dbDescribe('Synthetic file search benchmark', () => {
  it.runIf(process.env.WERFT_BENCH_CLOUD === '1')('measures warm searches including legacy references', async () => {
    await resetDatabase();
    const { db } = await import('../src/platform/db/index.js');
    const { fileMatch } = await import('../src/modules/search/sources.js');
    await db.transaction(async tx => {
      await tx.execute(sql`create temporary table file (id uuid primary key, current_version_id uuid, name text) on commit drop`);
      await tx.execute(sql`create temporary table file_version (id uuid primary key, file_id uuid, remote jsonb) on commit drop`);
      await tx.execute(sql`create temporary table drive_service (id uuid primary key, kind text) on commit drop`);
      await tx.execute(sql`insert into drive_service values (md5('cloud')::uuid, 'nextcloud')`);
      await tx.execute(sql`insert into file select md5(i::text)::uuid, md5(i::text)::uuid,
        case when i % 20 = 0 then 'PrivateOriginal' when i % 1000 = 1 then 'ReviewMarker' else 'Document' end || i || '.pdf'
        from generate_series(1,50000) i`);
      await tx.execute(sql`insert into file_version select id, id, case when name like 'PrivateOriginal%' then jsonb_build_object('serviceId',md5('cloud')::uuid) end from file`);
      await tx.execute(sql`create index on file using gin(name gin_trgm_ops)`);

      await tx.execute(sql`analyze file`);
      await tx.execute(sql`analyze file_version`);
      await tx.execute(sql`analyze drive_service`);
      for (const [needle, expected] of [['ReviewMarker', 50], ['PrivateOriginal', 0], ['Nextcloud', 2500]] as const) {
        const times: number[] = [];
        for (let i = 0; i < 13; i++) {
          const start = performance.now();
          const rows = await tx.execute(sql`select count(*)::int as n from file where ${fileMatch('%' + needle + '%')}`);
          if (i >= 2) times.push(performance.now() - start);
          expect(rows[0]?.n).toBe(expected);
        }
        times.sort((a,b) => a-b);
        process.stdout.write([needle, 'median ms', times[5]!.toFixed(2), 'max ms', times[10]!.toFixed(2)].join(' ') + String.fromCharCode(10));
      }
    });
  }, 60000);
});
