import { backchannel } from '../modules/identity/logout.js';
import { agentRoutes, runnerRoutes } from '../modules/agents/routes.js';
import { identity } from '../modules/identity/routes.js';
import { identityAuthHandler } from '../modules/identity/authHandler.js';
import { planning } from '../modules/planning/routes.js';
import { administration } from '../modules/administration/routes.js';
import { operationRoutes } from '../modules/operations/routes.js';
import { Hono, type Context } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { account, accountPublic } from '../modules/account/routes.js';
import { invitationsPublic, workspaces } from '../modules/workspaces/routes.js';
import { projects } from '../modules/projects/routes.js';
import { tasks } from '../modules/tasks/routes.js';
import { taskImportRoutes } from '../modules/taskimport/routes.js';
import { comments } from '../modules/comments/routes.js';
import { attachments } from '../modules/attachments/routes.js';
import { notifications, notificationsPublic } from '../modules/notifications/routes.js';
import { viewRoutes } from '../modules/views/routes.js';
import { activity } from '../modules/activity/routes.js';
import { myday } from '../modules/myday/routes.js';
import { search } from '../modules/search/routes.js';
import { sections } from '../modules/sections/routes.js';
import { labels } from '../modules/labels/routes.js';
import { checklists } from '../modules/checklists/routes.js';
import { emergency } from '../modules/emergency/routes.js';
import { filesRoutes } from '../modules/files/routes.js';
import { drivesRoutes } from '../modules/drives/routes.js';
import { externalRoutes } from '../modules/external/routes.js';
import { docsRoutes } from '../modules/docs/routes.js';
import { journalRoutes } from '../modules/journal/routes.js';
import { talkRoutes } from '../modules/talk/routes.js';
import { messengerRoutes } from '../modules/messenger/routes.js';
import { areaRoutes } from '../modules/areas/routes.js';
import { auth } from '../platform/auth.js';
import { sql } from '../platform/db/index.js';
import { config } from './config.js';
import { trustedRequestOrigin } from './request-origin.js';
import { mcpHandler } from '../modules/mcp/server.js';
import { davHandler } from '../modules/caldav/dav.js';
import { caldavRoutes } from '../modules/caldav/routes.js';
import { scimRoutes } from '../modules/scim/routes.js';
import { auditRoutes } from '../modules/audit/routes.js';
import { metricsHandler, monitoringRoutes } from '../modules/monitoring/routes.js';
import { privacyRoutes } from '../modules/privacy/routes.js';
import { isDraining } from '../platform/lifecycle.js';
import { observe } from '../platform/metrics.js';
import { policyRoutes } from '../modules/policies/routes.js';
import { samlRoutes } from '../modules/identity/saml.js';
import { handle as scimHandle } from '../modules/scim/service.js';
import { integrationRoutes } from '../modules/integrations/routes.js';
import { translate } from '../platform/i18n/index.js';
import { sessionMiddleware, type AppEnv } from './context.js';
import { calendarPublic, calendarRoutes } from '../modules/calendar/routes.js';
import { templateRoutes } from '../modules/templates/routes.js';
import { fieldRoutes } from '../modules/fields/routes.js';
import { sharePublic, shareRoutes } from '../modules/shares/routes.js';
import { intakePublic, intakeRoutes } from '../modules/intake/routes.js';
import { embedOriginsOf } from '../modules/intake/forms.js';
import { scheduleRoutes } from '../modules/schedule/routes.js';
import { decisionRoutes } from '../modules/decisions/routes.js';
import { peopleRoutes } from '../modules/people/routes.js';
import { budgetRoutes } from '../modules/budget/routes.js';
import { resourceRoutes } from '../modules/resources/routes.js';
import { goalRoutes } from '../modules/goals/routes.js';
import { pollPublic, pollRoutes } from '../modules/polls/routes.js';
import { lobbyRoutes } from '../modules/lobby/routes.js';
import { timeRoutes } from '../modules/time/routes.js';
import { capacityRoutes } from '../modules/capacity/routes.js';
import { jiraRoutes } from '../modules/jira/routes.js';
import { aiRoutes } from '../modules/ai/routes.js';
import { reportRoutes } from '../modules/reports/routes.js';
import { automationRoutes } from '../modules/automations/routes.js';
import { clientIp, requestContext } from '../platform/request.js';
import { errorResponse, requestLanguage } from './errors.js';
import { pinRoutes } from '../modules/pins/routes.js';
import { linkRoutes } from '../modules/links/routes.js';
import { embedRoutes } from '../modules/embeds/routes.js';
import { approvalRoutes } from '../modules/approvals/routes.js';
import { hintRoutes } from '../modules/hints/routes.js';
import { recentRoutes } from '../modules/recent/routes.js';
import { blueprintRoutes } from '../modules/blueprints/routes.js';
import { inspectionRoutes } from '../modules/inspections/routes.js';
import { runSheetRoutes } from '../modules/runsheets/routes.js';
import { materialRoutes } from '../modules/materials/routes.js';
import { planRoutes } from '../modules/plans/routes.js';
import { providerRoutes } from '../modules/providers/routes.js';
import { guardLinkGuestAuth } from '../modules/projectlinks/service.js';
import { projectLinkPublic, projectLinkRoutes } from '../modules/projectlinks/routes.js';

/** ADR 0281: SCIM requests carry channel and address for the audit log */
const scimWithContext = (c: Context) =>
  requestContext.run({ method: c.req.method, path: c.req.path, via: 'scim', ip: clientIp(c.req.raw.headers, (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress) }, () => scimHandle(c));

export function createApp() {
  const app = new Hono<AppEnv>();
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('cookie') && !trustedRequestOrigin(c.req.raw.headers)) {
      return c.json({ error: 'Anfrage von fremder Seite abgelehnt.' }, 403);
    }
    await next();
  });

  // Files delivered (attachments, storage, images in pages, exports) run in a sandbox – the general
  // CSP below would otherwise overwrite the more stringent of the file route
  app.use('*', async (c, next) => {
    await next();
    if (c.res.headers.has('content-disposition')) c.res.headers.set('content-security-policy', "sandbox; default-src 'none'");
  });
  // ADR 0304: the public page of a form may be framed by the origins its project lead allowed – this runs outside
  // secureHeaders, so it adjusts the finished headers; every other page keeps "frame-ancestors 'none'"
  app.use('/f/:token', async (c, next) => {
    await next();
    if (c.req.method !== 'GET' || !(c.res.headers.get('content-type') ?? '').startsWith('text/html')) return;
    const origins = await embedOriginsOf(c.req.param('token'));
    if (!origins.length) return;
    const csp = c.res.headers.get('content-security-policy');
    if (csp) c.res.headers.set('content-security-policy', csp.replace(/frame-ancestors [^;]*/, `frame-ancestors ${origins.join(' ')}`));
    c.res.headers.delete('x-frame-options');
  });
  app.use(
    '*',
    secureHeaders({
      crossOriginResourcePolicy: 'same-origin',
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        frameAncestors: ["'none'"],
        // F9 (ADR 0286, security check): directives without a default-src fallback
        baseUri: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
      },
      // F9: browser features Werft never uses stay off (also for embedded content)
      permissionsPolicy: { camera: [], microphone: [], geolocation: [], payment: [], usb: [], serial: [], bluetooth: [], hid: [] },
    }),
  );

  app.onError((err, c) => errorResponse(c, err));
  // ADR 0283: request metrics (route groups only)
  app.use('*', async (c, next) => {
    const t0 = performance.now();
    try {
      await next();
    } finally {
      observe(c.req.method, c.req.path, c.res.status, (performance.now() - t0) / 1000);
    }
  });
  app.get('/metrics', metricsHandler);

  // Liveness: Process is alive · Readiness: Database accessible (guideline, page 10)
  app.get('/api/health/live', (c) => c.json({ ok: true }));
  app.get('/api/health/ready', async (c) => {
    // ADR 0283: while shutting down report "not ready" so load balancers move traffic to other processes
    if (isDraining()) return c.json({ ok: false, draining: true, version: config.version }, 503);
    await sql`select 1`;
    return c.json({ ok: true, version: config.version });
  });

  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    // N01: Link guests do not manage an account (email, password, passkey) – only read and log out of session
    if (c.req.method === 'POST' || /\/passkey\//.test(c.req.path)) {
      const s = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
      if (s) guardLinkGuestAuth({ id: s.user.id, name: s.user.name, email: s.user.email, isInstanceAdmin: false }, c.req.path);
    }
    // ADR 0285: Better Auth gets the checked client address only (a header sent by the client is replaced)
    const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
    const ip = clientIp(c.req.raw.headers, socket);
    const headers = new Headers(c.req.raw.headers);
    if (ip) headers.set('x-werft-client-ip', ip);
    else headers.delete('x-werft-client-ip');
    return identityAuthHandler(new Request(c.req.raw, { headers }));
  });

  if (config.agents) app.route('/api/agents/v1', runnerRoutes);
  app.route('/', backchannel);
  app.use('/api/*', sessionMiddleware);
  // Request context for the guest examination (P15)
  app.use('/api/*', (c, next) => {
    const token = c.get('token');
    const via = token ? (token.kind === 'caldav' ? 'caldav' : c.req.header('x-werft-via') === 'mcp' ? 'mcp' : 'api') : 'web';
    const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
    return requestContext.run({ method: c.req.method, path: c.req.path, viewAs: c.req.header('x-werft-als') ?? null, lang: requestLanguage(c), via, ...(token?.kind === 'caldav' ? { workspaceScope: token.workspaceId, projectScope: token.projectIds ?? [], myDayScope: token.myDay ?? 'off' } : {}), ip: clientIp(c.req.raw.headers, socket) }, next);
  });
  app.route('/api', accountPublic);
  app.route('/api', invitationsPublic);
  app.route('/api', calendarPublic);
  app.route('/api', sharePublic);
  app.route('/api', intakePublic);
  app.route('/api', pollPublic);
  app.route('/api', projectLinkPublic);
  app.route('/api', notificationsPublic);
  app.route('/api', account);
  app.route('/api', administration);
  app.route('/api', identity);
  app.route('/api', operationRoutes);
  app.route('/api', workspaces);
  app.route('/api', projects);
  app.route('/api', tasks);
  app.route('/api', taskImportRoutes);
  app.route('/api', comments);
  app.route('/api', attachments);
  app.route('/api', notifications);
  app.route('/api', viewRoutes);
  app.route('/api', activity);
  app.route('/api', myday);
  app.route('/api', planning);
  app.route('/api', search);
  app.route('/api', sections);
  app.route('/api', labels);
  app.route('/api', checklists);
  app.route('/api', emergency);
  app.route('/api', filesRoutes);
  app.route('/api', drivesRoutes);
  app.route('/api', docsRoutes);
  app.route('/api', talkRoutes);
  app.route('/api', messengerRoutes);
  app.route('/api', journalRoutes);
  app.route('/api', areaRoutes);
  app.route('/api', calendarRoutes);
  app.route('/api', templateRoutes);
  app.route('/api', blueprintRoutes);
  app.route('/api', inspectionRoutes);
  app.route('/api', runSheetRoutes);
  app.route('/api', materialRoutes);
  app.route('/api', planRoutes);
  app.route('/api', providerRoutes);
  app.route('/api', fieldRoutes);
  app.route('/api', shareRoutes);
  app.route('/api', pinRoutes);
  app.route('/api', linkRoutes);
  app.route('/api', embedRoutes);
  app.route('/api', approvalRoutes);
  app.route('/api', hintRoutes);
  app.route('/api', recentRoutes);
  app.route('/api', externalRoutes);
  app.route('/api', projectLinkRoutes);
  app.route('/api', intakeRoutes);
  app.route('/api', scheduleRoutes);
  app.route('/api', decisionRoutes);
  app.route('/api', peopleRoutes);
  app.route('/api', budgetRoutes);
  app.route('/api', resourceRoutes);
  app.route('/api', goalRoutes);
  app.route('/api', pollRoutes);
  app.route('/api', lobbyRoutes);
  app.route('/api', timeRoutes);
  app.route('/api', capacityRoutes);
  app.route('/api', jiraRoutes);
  app.route('/api', aiRoutes);
  app.route('/api', agentRoutes);
  app.route('/api', reportRoutes);
  app.route('/api', integrationRoutes);
  app.route('/api', caldavRoutes);
  app.route('/api', scimRoutes);
  app.route('/api', auditRoutes);
  app.route('/api', monitoringRoutes);
  app.route('/api', privacyRoutes);
  app.route('/api', policyRoutes);
  app.route('/api', automationRoutes);
  app.all('/api/*', (c) => c.json({ code: 'not_found', message: translate('Nicht gefunden.', requestLanguage(c)) }, 404));

  // ADR 0274: MCP server for AI agents (API access as Bearer token; tools call the routes above)
  app.post('/mcp', mcpHandler(app));
  app.on(['GET', 'DELETE'], '/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));

  // ADR 0370: CalDAV for tasks (Apple Reminders, DAVx5, Thunderbird, Home Assistant …) – discovery per RFC 6764
  const dav = davHandler(app);
  app.all('/dav', dav);
  app.all('/dav/*', dav);
  app.all('/.well-known/caldav', (c) => c.redirect('/dav/', 301));

  // ADR 0278: SCIM 2.0 provisioning per workspace (identity providers; SCIM access as Bearer token)
  app.all('/scim/v2', scimWithContext);
  app.all('/scim/v2/*', scimWithContext);

  // ADR 0279: SAML 2.0 sign-in (metadata, start, assertion consumer service)
  app.route('/', samlRoutes);

  // Deliver frontend (Vite-Build), SPA fallback to index.html
  const indexFile = path.join(config.publicDir, 'index.html');
  if (existsSync(indexFile)) {
    const indexHtml = readFileSync(indexFile, 'utf8');
    const root = path.relative(process.cwd(), config.publicDir);
    app.use('/assets/*', serveStatic({ root, precompressed: true, onFound: (_p, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable') }));
    app.use('/project-photos/v1/*', serveStatic({ root, precompressed: true, onFound: (_p, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable') }));
    app.use('*', serveStatic({ root, precompressed: true, onFound: (p, c) => { if (p.endsWith('sw.js') || p.endsWith('.webmanifest') || p.endsWith('asset-list.json')) c.header('Cache-Control', 'no-cache'); } }));
    app.get('*', (c) => {
      c.header('Cache-Control', 'no-cache');
      return c.html(indexHtml);
    });
  }
  return app;
}
