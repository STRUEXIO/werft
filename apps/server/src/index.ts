import { backfillFileSearch } from './modules/files/searchText.js';
import { sweepAgentSchedules } from './modules/agents/schedules.js';
import { startPlanningWorker } from './modules/planning/worker.js';
import { loadRuntimeSettings } from './modules/administration/runtime.js';
import { drainSeconds, startDraining } from './platform/lifecycle.js';
import { pruneAudit } from './platform/audit.js';
import { effectiveDeliveryDays, pruneDeliveries } from './platform/deliveries.js';
import { runStorageMove } from './modules/administration/storageBackend.js';
import { effectiveAuditDays, effectiveTrashDays } from './platform/limits.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { linkCollabHandlers } from './modules/shares/collab.js';
import { mkdir } from 'node:fs/promises';
import { createApp } from './app/app.js';
import { config } from './app/config.js';
import { todayIn } from '@werft/domain';
import { runMigrations, sql, waitForDatabase } from './platform/db/index.js';
import { startEventListeners } from './platform/events.js';
import { pruneRelay, singleton, startCluster } from './platform/cluster.js';
import { pruneJobs, startJobWorker, stopJobWorker } from './platform/jobs.js';
import { purgeTalkAttachments } from './modules/talk/attachments.js';
import { purgeMessengerFiles } from './modules/messenger/fileRoutes.js';
import { purgeDeleted } from './modules/attachments/service.js';
import { purgeTrash } from './modules/files/service.js';
import { purgeArchived } from './modules/docs/service.js';
import { saveAllRooms } from './modules/docs/rooms.js';
import { runDigests } from './modules/notifications/personal.js';
import { expireGuests } from './modules/projects/guests.js';
import { pollMailbox } from './modules/intake/mail.js';
import { sweepTimeRules, sweepTimedRules } from './modules/automations/engine.js';
import { repairPausedLinkGuests } from './modules/projectlinks/service.js';
import { pruneOperations } from './platform/ops.js';
import { pollSeconds, purgeQuarantine } from './modules/operations/service.js';
import { purgeUploads } from './modules/intake/uploads.js';
import { purgePending } from './modules/intake/forms.js';
import { purgeIntake } from './modules/intake/service.js';
import { deliverWebhooks } from './modules/integrations/webhooks.js';
import { runWeekly } from './modules/ai/more.js';
import { runPollReminders } from './modules/polls/reminders.js';
import { checkLinks } from './modules/files/linkLookup.js';
import { runAiJournal, runAiMoments } from './modules/ai/journal.js';
import { purgeResults } from './modules/ai/results.js';
import { purgePeople } from './modules/people/service.js';
import { purgeExpiredProjects } from './modules/projects/trash.js';
import { resumePreviews } from './modules/files/preview.js';
import { wsHandlers } from './platform/realtime.js';
import { announceSetup } from './platform/setup.js';
import './platform/mail.js';

async function main() {
  if (config.secretMissing) console.warn('WARNING: WERFT_SECRET is unset. Use this configuration for development only.');
  await waitForDatabase();
  await runMigrations();
  await loadRuntimeSettings();
  await sql.listen('werft_settings', () => { void loadRuntimeSettings().catch(() => console.error('Could not reload settings.')); });
  await mkdir(config.dataDir, { recursive: true });
  await startEventListeners();
  // ADR 0275: Presence and joint writing about multiple server processes (lists/NOTIFY)
  await startCluster();
  startJobWorker();
  startPlanningWorker();
  // ADR 0130: Continue stale office previews
  void resumePreviews().catch(() => {});
  // ADR 0275: in several processes, only one cleans up
  const housekeeping = setInterval(() => void singleton('housekeeping', async () => {
    await pruneRelay().catch((e) => console.error('Cluster message cleanup', e));
    void pruneOperations().catch((e) => console.error('Operation cleanup', e));
    // ADR 0281: Audit protocol only as long as set
    void pruneAudit(effectiveAuditDays()).catch((e) => console.error('Audit log cleanup', e));
    // ADR 0300: shipping protocol with own time limit
    void pruneDeliveries(effectiveDeliveryDays()).catch((e) => console.error('Delivery log cleanup', e));
    void pruneJobs().catch((e) => console.error('Job cleanup', e));
    void purgeDeleted(effectiveTrashDays()).catch((e) => console.error('Attachment cleanup', e));
    void purgeTalkAttachments(effectiveTrashDays()).catch((e) => console.error('Conversation attachment cleanup', e));
    void purgeMessengerFiles().catch((e) => console.error('Chat file cleanup', e));
    void purgeTrash(effectiveTrashDays()).catch((e) => console.error('Trash cleanup', e));
    void purgeArchived(effectiveTrashDays()).catch((e) => console.error('Page cleanup', e));
    // ADR 0068: Quarantine notes (consignor, subject) not kept indefinitely
    void purgeQuarantine().catch((e) => console.error('Quarantine cleanup', e));
    // ADR 0073: Form Uploads not sent
    void purgeUploads().catch((e) => console.error('Form upload cleanup', e));
    void purgePending().catch((e) => console.error('Unconfirmed submission cleanup', e));
    void purgePeople(todayIn(config.timeZone)).catch((e) => console.error('Personal data retention', e));
    void purgeIntake().catch((e) => console.error('Intake record retention', e));
    // ADR 0125: Delete projects in the waste bin after storage
    void purgeExpiredProjects(effectiveTrashDays()).catch((e) => console.error('Project trash cleanup', e));
  }).catch((e) => console.error('Cleanup', e)), 3_600_000);
  // P23: Email summaries (due from 7:00 local time; blocked per person, i.e. accessible several times)
  // W09/W10: terminate expired guest access (the access decision checks the end anyway for each request)
  const guests = setInterval(() => void expireGuests().catch((e) => console.error('Guest access expiration', e)), 60_000);
  void expireGuests().catch(() => {});
  // B02: Clean old states “Share out, Linkguest still active” (0.63.0) at start – repeatable, harmless
  await repairPausedLinkGuests().catch((e) => console.error('Project link cleanup', e));
  const digests = setInterval(() => void runDigests().catch((e) => console.error('Summaries', e)), 15 * 60_000);
  // ADR 0065 (G04): Mail input via IMAP retrieval (only if set up); multiple instances: double delivery is idempotent
  // ADR 0221: always clocking – the mailbox can be switched on and off at runtime in the administration (without mailbox: nothing to do)
  // ADR 0280: resume moving files between storages after a restart (one process)
  const storageMove = setInterval(() => void runStorageMove().catch((e) => console.error('File migration', e instanceof Error ? e.message : e)), 60_000);
  const mailIntake = setInterval(() => void singleton('mail-intake', pollMailbox).catch((e) => console.error('Incoming mail retrieval', e instanceof Error ? e.message : e)), pollSeconds() * 1000);
  // ADR 0066: Time Rules (A08) – every 15 minutes; each run is unique for each occasion and person
  // ADR 0095: Webhooks – delivering the next events per webhook every 10 seconds
  const webhooks = setInterval(() => void deliverWebhooks().catch((e) => console.error('Webhooks', e)), 10_000);
  const agentSchedules = config.agents
    ? setInterval(() => void singleton('agent-schedules', sweepAgentSchedules).catch(() => console.error('Agent schedule sweep failed')), 60_000)
    : undefined;
  const checkDeadlines = () => void singleton('timed-rules', () => sweepTimedRules()).catch(() => console.error('Timed rule sweep failed'));
  const timedRules = setInterval(checkDeadlines, 30_000);
  checkDeadlines();
  const timeRules = setInterval(() => void sweepTimeRules().catch((e) => console.error('Scheduled rules', e)), 15 * 60_000);
  // F15 (ADR 0296): weekly AI status report drafts by mail
  const aiWeekly = setInterval(() => void runWeekly().catch((e) => console.error('Weekly AI report', e)), 15 * 60_000);
  // 0.308: Reminder before the end of a vote
  const pollReminders = setInterval(() => void runPollReminders().catch((e) => console.error('Poll reminder', e)), 15 * 60_000);
  // ADR 0326: AI journal – day and week summaries, checked hourly
  const aiJournal = setInterval(() => void runAiJournal().then(() => purgeResults()).catch((e) => console.error('AI journal', e)), 60 * 60_000);
  // ADR 0328: decisions and milestones – every five minutes
  const aiMoments = setInterval(() => void runAiMoments().catch((e) => console.error('AI journal', e)), 5 * 60_000);
  // ADR 0318: link check (only when the instance allows fetching links) – one round at a time
  let checkingLinks = false;
  const indexFiles = () => void singleton('file-search', backfillFileSearch).catch(() => console.error('File indexing failed'));
  indexFiles();
  const fileSearch = setInterval(indexFiles, 30_000);
  const linkChecks = setInterval(() => {
    if (checkingLinks) return;
    checkingLinks = true;
    void checkLinks()
      .catch((e) => console.error('Link check', e))
      .finally(() => (checkingLinks = false));
  }, 60 * 60_000);
  void sweepTimeRules().catch(() => {});
  if (config.imap) void pollMailbox().catch((e) => console.error('Incoming mail retrieval', e instanceof Error ? e.message : e));
  await announceSetup();

  // WebSocket route in an external app so it grabs before the SPA fallback
  const root = new Hono();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app: root });
  root.get('/api/ws', upgradeWebSocket((c) => wsHandlers(c.req.raw.headers)));
  // P22: Co-writing via a share link (without account)
  root.get(
    '/api/s/:token/collab',
    upgradeWebSocket((c) => linkCollabHandlers(c.req.param('token')!, c.req.query('p') || undefined, c.req.query('name'), c.req.header('origin'), config.publicUrl)),
  );
  root.route('/', createApp());

  const server = serve({ fetch: root.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(`Werft ${config.version} listening on port ${info.port} (${config.publicUrl})`);
  });
  injectWebSocket(server);
  // 0.148.1: Browsers keep connections open and use them again.
  // 5 s) exactly, while the browser sends a POST request on it, it ends as “Failed to fetch” – POST will never
  // Keep open longer than browsers/proxys (chromium ~300 s in the pool, proxies usually 60 s).
  const http = server as unknown as { keepAliveTimeout: number; headersTimeout: number };
  http.keepAliveTimeout = 65_000;
  http.headersTimeout = 66_000;

  // ADR 0283: updates without downtime – report "not ready", let the load balancer drain, finish running requests,
  // ask WebSocket clients to reconnect elsewhere (1012), save open pages, then exit.
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    startDraining();
    const drain = drainSeconds();
    console.log(drain ? `Shutting down in ${drain} seconds while traffic drains…` : 'Shutting down…');
    if (drain) await new Promise((r) => setTimeout(r, drain * 1000));
    clearInterval(housekeeping);
    clearInterval(digests);
    clearInterval(guests);
    clearInterval(storageMove);
    if (mailIntake) clearInterval(mailIntake);
    clearInterval(agentSchedules);
    clearInterval(timeRules);
    clearInterval(timedRules);
    clearInterval(aiWeekly);
    clearInterval(aiJournal);
    clearInterval(aiMoments);
    clearInterval(pollReminders);
    clearInterval(fileSearch);
    clearInterval(linkChecks);
    clearInterval(webhooks);
    stopJobWorker();
    // The adapter owns all upgrades, including anonymous link editors and pending handshakes.
    const drainMs = elapsed();
    const sockets = wss.clients.size;
    let socketsMs: number | null = null;
    let httpMs: number | null = null;
    const closed = new Promise<void>(resolve => server.close(() => { httpMs = elapsed(); resolve(); }));
    // A request running at SIGTERM may return to the keep-alive pool after the first sweep.
    // Reap only idle connections. Keep the existing deadline for active work.
    const closeIdle = () => {
      if ('closeIdleConnections' in server) server.closeIdleConnections();
    };
    closeIdle();
    const sweep = setInterval(closeIdle, 100);
    const disconnected = new Promise<void>(resolve => wss.close(() => { socketsMs = elapsed(); resolve(); }));
    for (const socket of wss.clients) {
      try { socket.close(1012, 'service-restart'); } catch { /* Already disconnected. */ }
    }
    await Promise.race([Promise.all([closed, disconnected]), new Promise(r => setTimeout(r, 20_000))]);
    clearInterval(sweep);
    const saveStart = elapsed();
    await saveAllRooms().catch(() => console.error('Save pages'));
    const saved = elapsed();
    await sql.end({ timeout: 5 });
    console.log('Shutdown timing', JSON.stringify({ drainMs, sockets, socketsMs, httpMs, saveMs: saved - saveStart, totalMs: elapsed() }));
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Startup failed', err);
  process.exit(1);
});
