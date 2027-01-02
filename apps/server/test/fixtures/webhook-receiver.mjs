// Loopback-only test receiver. Kill the process between commit and acknowledgement.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const [path, port, mode] = process.argv.slice(2);
const db = new DatabaseSync(path);
db.exec(`
  CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS actions (entity TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attempts (id TEXT NOT NULL);
`);
const server = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.end(JSON.stringify({
      attempts: db.prepare('SELECT id FROM attempts ORDER BY rowid').all().map(row => row.id),
      actions: db.prepare('SELECT entity FROM actions ORDER BY rowid').all().map(row => row.entity),
    }));
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const { id, entityId } = JSON.parse(body);
  if (!id || id !== req.headers['x-werft-delivery']) {
    res.writeHead(400).end();
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  db.prepare('INSERT INTO attempts VALUES (?)').run(id);
  if (db.prepare('INSERT OR IGNORE INTO deliveries VALUES (?)').run(id).changes) {
    db.prepare('INSERT INTO actions VALUES (?)').run(entityId);
  }
  db.exec('COMMIT');
  if (mode === 'crash') process.kill(process.pid, 'SIGKILL');
  else res.end('ok');
});
server.listen(Number(port), '127.0.0.1', () => process.send(server.address().port));
process.on('disconnect', () => process.exit());
