process.env.TZ ??= 'Europe/Berlin';
// Integrationstests laufen nur mit WERFT_TEST_DATABASE_URL (eigene, wegwerfbare Datenbank – wird geleert!)
const url = process.env.WERFT_TEST_DATABASE_URL;
if (url) {
  // Testdateien laufen parallel: jeder Vitest-Worker bekommt eine eigene Datenbank (`<name>_<worker>`), sonst leeren
  // sich die Dateien gegenseitig die Daten. Die Datenbank entsteht beim ersten Gebrauch.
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
