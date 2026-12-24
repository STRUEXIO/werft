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
import { sweepTimeRules } from './modules/automations/engine.js';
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
import { closeAllSockets, wsHandlers } from './platform/realtime.js';
import { announceSetup } from './platform/setup.js';
import './platform/mail.js';

async function main() {
  if (config.secretMissing) console.warn('WARNUNG: WERFT_SECRET ist nicht gesetzt – nur für die Entwicklung geeignet.');
  await waitForDatabase();
  await runMigrations();
  await loadRuntimeSettings();
  await sql.listen('werft_settings', () => { void loadRuntimeSettings().catch(() => console.error('Einstellungen konnten nicht neu geladen werden.')); });
  await mkdir(config.dataDir, { recursive: true });
  await startEventListeners();
  // ADR 0275: Präsenz und gemeinsames Schreiben über mehrere Server-Prozesse (LISTEN/NOTIFY)
  await startCluster();
  startJobWorker();
  startPlanningWorker();
  // ADR 0130: liegengebliebene Office-Vorschauen fortsetzen
  void resumePreviews().catch(() => {});
  // ADR 0275: bei mehreren Prozessen räumt jeweils nur einer auf
  const housekeeping = setInterval(() => void singleton('housekeeping', async () => {
    await pruneRelay().catch((e) => console.error('Aufräumen Cluster-Nachrichten', e));
    void pruneOperations().catch((e) => console.error('Aufräumen Operationen', e));
    // ADR 0281: Audit-Protokoll nur so lange wie eingestellt
    void pruneAudit(effectiveAuditDays()).catch((e) => console.error('Aufräumen Audit-Protokoll', e));
    // ADR 0300: Versandprotokoll mit eigener Frist
    void pruneDeliveries(effectiveDeliveryDays()).catch((e) => console.error('Aufräumen Versandprotokoll', e));
    void pruneJobs().catch((e) => console.error('Aufräumen Aufträge', e));
    void purgeDeleted(effectiveTrashDays()).catch((e) => console.error('Aufräumen Anhänge', e));
    void purgeTalkAttachments(effectiveTrashDays()).catch((e) => console.error('Aufräumen Gesprächsanhänge', e));
    void purgeMessengerFiles().catch((e) => console.error('Aufräumen Chatdateien', e));
    void purgeTrash(effectiveTrashDays()).catch((e) => console.error('Aufräumen Papierkorb', e));
    void purgeArchived(effectiveTrashDays()).catch((e) => console.error('Aufräumen Seiten', e));
    // ADR 0068: Quarantäne-Vermerke (Absender, Betreff) nicht unbegrenzt aufbewahren
    void purgeQuarantine().catch((e) => console.error('Aufräumen Quarantäne', e));
    // ADR 0073: nicht abgeschickte Formular-Uploads
    void purgeUploads().catch((e) => console.error('Aufräumen Formular-Uploads', e));
    void purgePending().catch((e) => console.error('Aufräumen unbestätigter Einreichungen', e));
    void purgePeople(todayIn(config.timeZone)).catch((e) => console.error('Aufbewahrung Personendaten', e));
    void purgeIntake().catch((e) => console.error('Aufbewahrung Eingangsvorgänge', e));
    // ADR 0125: Projekte im Papierkorb nach der Aufbewahrung endgültig löschen
    void purgeExpiredProjects(effectiveTrashDays()).catch((e) => console.error('Aufräumen Projekt-Papierkorb', e));
  }).catch((e) => console.error('Aufräumen', e)), 3_600_000);
  // P23: E-Mail-Zusammenfassungen (fällig ab 7 Uhr Ortszeit; je Person gesperrt, also mehrfach aufrufbar)
  // W09/W10: abgelaufene Gastzugänge beenden (der Zugriffsentscheid prüft das Ende ohnehin bei jeder Anfrage)
  const guests = setInterval(() => void expireGuests().catch((e) => console.error('Gastzugänge ablaufen lassen', e)), 60_000);
  void expireGuests().catch(() => {});
  // B02: Altzustände „Teilen aus, Linkgast noch aktiv“ (0.63.0) beim Start bereinigen – wiederholbar, unschädlich
  await repairPausedLinkGuests().catch((e) => console.error('Bestandsbereinigung Projektlinks', e));
  const digests = setInterval(() => void runDigests().catch((e) => console.error('Zusammenfassungen', e)), 15 * 60_000);
  // ADR 0065 (G04): Mail-Eingang per IMAP-Abruf (nur wenn eingerichtet); mehrere Instanzen: Doppelzustellung ist idempotent
  // ADR 0221: immer takten – das Postfach lässt sich zur Laufzeit in der Verwaltung ein- und ausschalten (ohne Postfach: nichts zu tun)
  // ADR 0280: resume moving files between storages after a restart (one process)
  const storageMove = setInterval(() => void runStorageMove().catch((e) => console.error('Dateiumzug', e instanceof Error ? e.message : e)), 60_000);
  const mailIntake = setInterval(() => void singleton('mail-intake', pollMailbox).catch((e) => console.error('Mail-Eingang abrufen', e instanceof Error ? e.message : e)), pollSeconds() * 1000);
  // ADR 0066: Zeitregeln (A08) – alle 15 Minuten; jeder Lauf ist je Anlass und Person einmalig
  // ADR 0095: Webhooks – alle 10 s die nächsten Ereignisse je Webhook zustellen
  const webhooks = setInterval(() => void deliverWebhooks().catch((e) => console.error('Webhooks', e)), 10_000);
  const timeRules = setInterval(() => void sweepTimeRules().catch((e) => console.error('Zeitregeln', e)), 15 * 60_000);
  // F15 (ADR 0296): weekly AI status report drafts by mail
  const aiWeekly = setInterval(() => void runWeekly().catch((e) => console.error('KI-Wochenbericht', e)), 15 * 60_000);
  // 0.308: Erinnerung vor Ende einer Abstimmung
  const pollReminders = setInterval(() => void runPollReminders().catch((e) => console.error('Abstimmungs-Erinnerung', e)), 15 * 60_000);
  // ADR 0326: AI journal – day and week summaries, checked hourly
  const aiJournal = setInterval(() => void runAiJournal().then(() => purgeResults()).catch((e) => console.error('KI-Journal', e)), 60 * 60_000);
  // ADR 0328: decisions and milestones – every five minutes
  const aiMoments = setInterval(() => void runAiMoments().catch((e) => console.error('KI-Journal', e)), 5 * 60_000);
  // ADR 0318: link check (only when the instance allows fetching links) – one round at a time
  let checkingLinks = false;
  const linkChecks = setInterval(() => {
    if (checkingLinks) return;
    checkingLinks = true;
    void checkLinks()
      .catch((e) => console.error('Linkprüfung', e))
      .finally(() => (checkingLinks = false));
  }, 60 * 60_000);
  void sweepTimeRules().catch(() => {});
  if (config.imap) void pollMailbox().catch((e) => console.error('Mail-Eingang abrufen', e instanceof Error ? e.message : e));
  await announceSetup();

  // WebSocket-Route in einer äußeren App, damit sie vor dem SPA-Fallback greift
  const root = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app: root });
  root.get('/api/ws', upgradeWebSocket((c) => wsHandlers(c.req.raw.headers)));
  // P22: Mitschreiben über einen Freigabelink (ohne Konto)
  root.get(
    '/api/s/:token/collab',
    upgradeWebSocket((c) => linkCollabHandlers(c.req.param('token')!, c.req.query('p') || undefined, c.req.query('name'), c.req.header('origin'), config.publicUrl)),
  );
  root.route('/', createApp());

  const server = serve({ fetch: root.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(`Werft ${config.version} läuft auf Port ${info.port} (${config.publicUrl})`);
  });
  injectWebSocket(server);
  // 0.148.1: Browser halten Verbindungen offen und verwenden sie wieder. Schließt Node eine ruhende Verbindung (Vorgabe
  // 5 s) genau, während der Browser darauf eine POST-Anfrage schickt, endet sie als „Failed to fetch“ – POST wird nie
  // automatisch wiederholt. Länger offen halten als Browser/Proxys (Chromium ~300 s im Pool, Proxys meist 60 s).
  const http = server as unknown as { keepAliveTimeout: number; headersTimeout: number };
  http.keepAliveTimeout = 65_000;
  http.headersTimeout = 66_000;

  // ADR 0283: updates without downtime – report "not ready", let the load balancer drain, finish running requests,
  // ask WebSocket clients to reconnect elsewhere (1012), save open pages, then exit.
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    startDraining();
    const drain = drainSeconds();
    console.log(drain ? `Fahre herunter – ${drain} s Übergabe an andere Prozesse …` : 'Fahre herunter …');
    if (drain) await new Promise((r) => setTimeout(r, drain * 1000));
    clearInterval(housekeeping);
    clearInterval(digests);
    clearInterval(guests);
    clearInterval(storageMove);
    if (mailIntake) clearInterval(mailIntake);
    clearInterval(timeRules);
    clearInterval(aiWeekly);
    clearInterval(aiJournal);
    clearInterval(aiMoments);
    clearInterval(pollReminders);
    clearInterval(linkChecks);
    clearInterval(webhooks);
    stopJobWorker();
    const closed = new Promise<void>((r) => server.close(() => r()));
    (server as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.();
    closeAllSockets(1012, 'service-restart');
    await Promise.race([closed, new Promise((r) => setTimeout(r, 20_000))]);
    await saveAllRooms().catch((e) => console.error('Seiten sichern', e));
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Start fehlgeschlagen', err);
  process.exit(1);
});
