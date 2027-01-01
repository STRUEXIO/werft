import { notifyMeChanged } from './events.js';
import { betterAuth } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { audit } from './audit.js';
import { clientIp } from './request.js';
import { betterAuthStorage } from './ratelimit.js';
import { setSessionCookie } from 'better-auth/cookies';
import * as z from 'zod';
import { consumeSignInCode } from './signInCode.js';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { magicLink } from 'better-auth/plugins/magic-link';
import { passkey } from '@better-auth/passkey';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { eq } from 'drizzle-orm';
import { config } from '../app/config.js';
import { db, schema } from './db/index.js';
import { enqueueMail } from './mail.js';
import { revokePersonalAccess } from './revokeAccess.js';
import { needsSetup, signupContext } from './setup.js';

/** ADR 0281: how a session was created, from the Better Auth path */
function signInMethod(path: string): string {
  if (path.startsWith('/sign-in/email')) return 'password';
  if (path.startsWith('/magic-link')) return 'magic-link';
  if (path.startsWith('/passkey')) return 'passkey';
  if (path.startsWith('/callback/') || path.startsWith('/oauth2/callback')) return 'oidc';
  if (path.startsWith('/sign-in-code')) return 'saml';
  if (path.startsWith('/reset-password')) return 'password-reset';
  if (path.startsWith('/sign-up')) return 'invitation';
  return path.replace(/^\//, '').slice(0, 40) || 'other';
}
const ACCOUNT_EVENTS: Record<string, string> = {
  '/change-password': 'auth.password.change',
  '/reset-password': 'auth.password.reset',
  '/unlink-account': 'auth.account.unlink',
  '/passkey/verify-registration': 'auth.passkey.add',
  '/passkey/delete-passkey': 'auth.passkey.remove',
  '/revoke-session': 'auth.sessions.revoke',
  '/revoke-sessions': 'auth.sessions.revoke',
  '/revoke-other-sessions': 'auth.sessions.revoke',
  '/sign-out': 'auth.sign_out',
  '/change-email': 'auth.email.change',
};

/** ADR 0279: exchange a one-time sign-in code (SAML) for a normal session – GET, the code is the only proof */
const signInCodePlugin = {
  id: 'werft-sign-in-code',
  endpoints: {
    signInCode: createAuthEndpoint('/sign-in-code', { method: 'GET', query: z.object({ code: z.string().max(200) }) }, async (ctx) => {
      const r = await consumeSignInCode(ctx.query.code);
      const user = r ? await ctx.context.internalAdapter.findUserById(r.userId) : null;
      if (!r || !user) throw ctx.redirect('/anmelden?providerError=1');
      const session = await ctx.context.internalAdapter.createSession(user.id);
      if (!session) throw ctx.redirect('/anmelden?providerError=1');
      await setSessionCookie(ctx, { session, user });
      throw ctx.redirect(r.redirect);
    }),
  },
};

/** Passkeys need https (exception: localhost) */
export const passkeysAvailable = (() => {
  const u = new URL(config.publicUrl);
  return u.protocol === 'https:' || u.hostname === 'localhost';
})();

/**
 * Registration (decision "Guest Registration"): Email + Password, Magic Link as standard without password,
 * Passkey optional. Accounts are created only via the setup or an invitation - never via open registration.
 */
export function createAuth(provider?: GenericOAuthConfig, authorize?: (userId: string) => Promise<void>) { return betterAuth({
  appName: 'Werft',
  baseURL: config.publicUrl,
  basePath: '/api/auth',
  secret: config.secret,
  trustedOrigins: [config.publicUrl, ...config.trustedOrigins],
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      passkey: schema.passkey,
    },
  }),
  user: {
    additionalFields: {
      isInstanceAdmin: { type: 'boolean', required: false, defaultValue: false, input: false },
    },
  },
  // Entra often does not deliver email_verified. Trust applies only to the explicit link
  // from a fresh local session, still with the same email and without implicit linking.
  account: { encryptOAuthTokens: true, accountLinking: { enabled: true, disableImplicitLinking: true, trustedProviders: provider ? [provider.providerId] : [] } },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    autoSignIn: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    revokeSessionsOnPasswordReset: true,
    // ADR 0374: a reset also ends API accesses and CalDAV passwords
    onPasswordReset: async ({ user }) => { await db.transaction(async tx => { await revokePersonalAccess(tx, user.id); await notifyMeChanged(tx, user.id); }); },
    sendResetPassword: async ({ user, url }) => {
      await enqueueMail(db, {
        to: user.email,
        log: { kind: 'password-reset', actorId: user.id },
        subject: 'Passwort zurücksetzen',
        lines: [
          `Hallo ${user.name},`,
          'jemand (hoffentlich du) möchte das Passwort für dein Werft-Konto zurücksetzen. Der Link ist eine Stunde gültig.',
          'Wenn du das nicht warst, kannst du diese E-Mail ignorieren.',
        ],
        button: { label: 'Neues Passwort festlegen', url },
      });
    },
  },
  plugins: [
    ...(provider ? [genericOAuth({ config: [provider] })] : []),
    magicLink({
      expiresIn: 15 * 60,
      disableSignUp: true,
      storeToken: 'hashed',
      sendMagicLink: async ({ email, url }) => {
        // Answer remains the same (does not reveal if the account exists), but mails only to existing accounts
        const [known] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email.toLowerCase())).limit(1);
        if (!known) return;
        await enqueueMail(db, {
          to: email,
          log: { kind: 'sign-in-link', actorId: known.id },
          subject: 'Dein Anmeldelink für Werft',
          lines: ['Hier ist dein Anmeldelink. Er ist 15 Minuten gültig und funktioniert nur einmal.', 'Wenn du dich nicht anmelden wolltest, ignoriere diese E-Mail.'],
          button: { label: 'Jetzt anmelden', url },
        });
      },
    }),
    signInCodePlugin,
    passkey({
      rpID: new URL(config.publicUrl).hostname,
      rpName: config.instanceName,
      origin: config.publicUrl,
    }),
  ],
  session: {
    additionalFields: { loginProvider: { type: 'string', required: false, input: false } },
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  rateLimit: {
    // In production standard on; additionally stricter limits for registration channels
    customRules: {
      '/sign-in/email': { window: 60, max: 10 },
      '/sign-in/magic-link': { window: 60, max: 5 },
      '/request-password-reset': { window: 300, max: 5 },
    },
    // ADR 0285: one counter for all server processes (PostgreSQL)
    customStorage: betterAuthStorage,
  },
  advanced: {
    database: { generateId: () => crypto.randomUUID() },
    // ADR 0285: the app sets this header itself from the checked client address (trusted proxies only)
    ipAddress: { ipAddressHeaders: ['x-werft-client-ip'] },
  },
  // ADR 0281: account security events and failed password sign-ins in the audit log
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      const failed = isAPIError(ctx.context.returned);
      const ip = ctx.headers?.get('x-werft-client-ip') ?? clientIp(ctx.headers ?? new Headers()) ?? null;
      if (ctx.path === '/sign-in/email' && failed) {
        const email = typeof (ctx.body as { email?: unknown })?.email === 'string' ? String((ctx.body as { email: string }).email).toLowerCase().slice(0, 254) : null;
        await audit(db, { action: 'auth.sign_in.failed', via: 'web', ip, detail: { method: 'password', email } }).catch(() => {});
        return;
      }
      const action = ACCOUNT_EVENTS[ctx.path];
      const userId = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id;
      if (action && !failed && userId) await audit(db, { action, actorId: userId, via: 'web', ip }).catch(() => {});
    }),
  },
  databaseHooks: {
    account: { create: {
      before: async (account) => {
        if (authorize && account.providerId === provider?.providerId) await authorize(account.userId);
      },
      after: async (account) => {
        if (account.providerId !== 'credential') await audit(db, { action: 'auth.account.link', actorId: account.userId, via: 'web', detail: { provider: account.providerId } }).catch(() => {});
      },
    } },
    session: { create: {
      before: async (session) => {
        if (authorize) await authorize(session.userId);
        const [account] = await db.select({ blocked: schema.user.loginBlocked }).from(schema.user).where(eq(schema.user.id, session.userId));
        if (account?.blocked) throw new APIError('FORBIDDEN', { message: 'Anmeldung nicht möglich.' });
        return { data: { ...session, loginProvider: provider?.providerId ?? null } };
      },
      // ADR 0281: every new session is a sign-in in the audit log (method from the path that created it)
      after: async (session, ctx) => {
        await audit(db, { action: 'auth.sign_in', actorId: session.userId, via: 'web', ip: session.ipAddress ?? null,
          detail: { method: signInMethod(ctx?.path ?? ''), userAgent: session.userAgent ?? null } }).catch((e) => console.error('Audit Anmeldung', e));
      },
    } },
    user: {
      create: {
        before: async (raw) => {
          const email = raw.email.toLowerCase();
          const ctx = signupContext.getStore();
          if (!ctx) {
            if (await needsSetup()) throw new APIError('FORBIDDEN', { message: 'Werft ist noch nicht eingerichtet.' });
            throw new APIError('FORBIDDEN', { message: 'Konten entstehen nur über eine Einladung.' });
          }
          // Checked way: address must be exactly the checked way; Postbox is thus considered confirmed
          if (ctx.email !== email) throw new APIError('FORBIDDEN', { message: 'Die E-Mail-Adresse passt nicht zur Einladung.' });
          return { data: { ...raw, email, emailVerified: true, image: null } };
        },
        after: async (u) => {
          // The account from the setup becomes instance-admin
          if (signupContext.getStore()?.kind === 'setup') {
            await db.update(schema.user).set({ isInstanceAdmin: true }).where(eq(schema.user.id, u.id));
          }
        },
      },
    },
  },
}); }
export const auth = createAuth();
