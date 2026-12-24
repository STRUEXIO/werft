process.env.TZ ??= 'Europe/Berlin';
// Integration tests run only with WERFT_TEST_DATABASE_URL (own, disposable database – emptied!)
const url = process.env.WERFT_TEST_DATABASE_URL;
if (url) {
  // Integration fixtures include German AI prompts, emails and validation messages.
  process.env.WERFT_LANGUAGE ??= 'de';
  // Give each worker a separate database so parallel tests cannot erase each other's data.
  // Create the database on first use.
  const pool = process.env.VITEST_POOL_ID;
  let own = url;
  if (pool) {
    const u = new URL(url);
    const name = `${u.pathname.slice(1) || 'werft_test'}_${pool}`;
    u.pathname = `/${name}`;
    own = u.toString();
    const { default: postgres } = await import('postgres');
    const admin = postgres(url, { max: 1, onnotice: () => {} });
    try {
      const [hit] = await admin`select 1 from pg_database where datname = ${name}`;
      if (!hit) await admin.unsafe(`create database "${name}"`).catch((e: { code?: string }) => (e.code === '42P04' ? undefined : Promise.reject(e)));
    } finally {
      await admin.end();
    }
  }
  process.env.DATABASE_URL = own;
  process.env.WERFT_DATA_DIR ??= `/tmp/werft-test-data${pool ? `-${pool}` : ''}`;
  process.env.WERFT_SECRET ??= 'test-secret-0123456789-0123456789-0123456789';
  process.env.WERFT_URL ??= 'http://localhost:3999';
  process.env.WERFT_MAIL_CAPTURE = '1';
  process.env.WERFT_PUSH_CAPTURE = '1';
}
export {};
