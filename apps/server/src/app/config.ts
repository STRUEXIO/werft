import path from 'node:path';
import { z } from 'zod';

/**
 * Configuration of environment variables, checked at start (guideline, page 10): If mandatory values are
 * missing in production, the server does not start.
 */
const env = (name: string): string | undefined => {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
};

const isProduction = process.env.NODE_ENV === 'production';

function databaseUrl(): string {
  const direct = env('DATABASE_URL');
  if (direct) return direct;
  const host = env('DB_HOST') ?? 'localhost';
  const port = env('DB_PORT') ?? '5432';
  const name = env('DB_DATABASE') ?? 'werft';
  const user = env('DB_USERNAME') ?? 'werft';
  const pass = env('DB_PASSWORD') ?? 'werft';
  // ADR 0285: encrypted connection to a database on another server or a managed service (require, verify-full)
  const sslmode = env('DB_SSLMODE');
  const query = sslmode && sslmode !== 'disable' ? `?sslmode=${encodeURIComponent(sslmode)}` : '';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${name}${query}`;
}

function publicUrl(): string {
  let url = env('WERFT_URL') ?? `http://localhost:${env('WERFT_PORT') ?? '3000'}`;
  if (!/^https?:\/\//.test(url)) url = `https://${url}`;
  return url.replace(/\/+$/, '');
}

// Time zone of the instance (day limits for reminders and full-day events)
process.env.TZ = env('TZ') ?? 'Europe/Berlin';

const schema = z.object({
  port: z.coerce.number().int().min(1).max(65535),
  publicUrl: z.url(),
  databaseUrl: z.string().min(1),
  secret: z.string().min(32, 'WERFT_SECRET muss mindestens 32 Zeichen lang sein'),
  dataDir: z.string(),
  publicDir: z.string(),
  version: z.string(),
  timeZone: z.string(),
  agents: z.boolean(),
  agentLocalUrl: z.string().refine(value => {
    if (!value) return true;
    const url = URL.parse(value);
    return !!url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  }, 'Expected an HTTP(S) model API base URL without credentials'),
  agentLocalModels: z.array(z.string().min(1).max(120).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]*$/).refine(m => !/[:_-]cloud$/i.test(m))).max(32),
  agentDailyLimit: z.coerce.number().int().min(0).max(100000),
  instanceName: z.string().min(1).max(80),
  /** ADR 0244: language for people without a personal choice (mails) and for requests without one */
  defaultLanguage: z.enum(['en', 'de']),
  /** Dates after which deleted attachments are finally removed (P10) */
  trashDays: z.coerce.number().int().min(1).max(3650),
  quarantineDays: z.coerce.number().int().min(1).max(3650),
  /** ADR 0095: Webhooks also to http and internal addresses (Development/Tests only) */
  webhookAllowPrivate: z.boolean(),
  setupKey: z.string().nullable(),
  adminEmail: z.string().nullable(),
  trustedOrigins: z.array(z.string()),
  /** ADR 0276: S3-compatible file storage instead of the local volume (null = volume under WERFT_DATA_DIR/files) */
  s3: z
    .object({
      endpoint: z.string().url(),
      region: z.string().min(1),
      bucket: z.string().min(3).max(63),
      accessKeyId: z.string().min(1),
      secretAccessKey: z.string().min(1),
      prefix: z.string().max(200),
      pathStyle: z.boolean(),
    })
    .nullable(),
  smtp: z
    .object({
      host: z.string(),
      port: z.coerce.number().int(),
      secure: z.boolean(),
      user: z.string().nullable(),
      password: z.string().nullable(),
      from: z.string(),
    })
    .nullable(),
  /**
   * ADR 0065 (G04): Mail input by IMAPA mailbox for the instance; projects get plus
   * addresses`eingang+<token>@domain`Without any information, the mail inbox is off.
   */
  imap: z
    .object({
      host: z.string(),
      port: z.coerce.number().int(),
      secure: z.boolean(),
      /** ADR 0221: Force STARTTLS (port 143) */
      starttls: z.boolean().default(false),
      /** ADR 0222: Allow self-signed certificate */
      allowSelfSigned: z.boolean().default(false),
      user: z.string(),
      password: z.string(),
      mailbox: z.string(),
      address: z.string().email(),
    })
    .nullable(),
});

function load() {
  const secret = env('WERFT_SECRET');
  if ((!secret || secret.trim().length < 32 || /^(dev-secret|change-me)/i.test(secret)) && isProduction) {
    console.error('Startup aborted. Set WERFT_SECRET to a unique random value of at least 32 characters (e.g. openssl rand -base64 48).');
    process.exit(1);
  }
  const smtpHost = env('SMTP_HOST');
  const smtpPort = Number(env('SMTP_PORT') ?? '587');
  const imapHost = env('IMAP_HOST');
  const imapPort = Number(env('IMAP_PORT') ?? '993');
  const parsed = schema.safeParse({
    port: env('WERFT_PORT') ?? '3000',
    publicUrl: publicUrl(),
    databaseUrl: databaseUrl(),
    secret: secret ?? 'dev-secret-nur-fuer-die-entwicklung-0123456789',
    dataDir: path.resolve(env('WERFT_DATA_DIR') ?? './data'),
    publicDir: path.resolve(env('WERFT_PUBLIC_DIR') ?? './public'),
    version: env('WERFT_VERSION') ?? '0.1.0-dev',
    timeZone: process.env.TZ,
    agents: env('WERFT_AGENTS') === '1',
    agentLocalUrl: env('WERFT_AGENTS') === '1' ? env('WERFT_AGENT_LOCAL_URL')?.trim().replace(/\/+$/, '') ?? '' : '',
    agentLocalModels: env('WERFT_AGENTS') === '1' ? [...new Set((env('WERFT_AGENT_LOCAL_MODELS') ?? '').split(',').map(m => m.trim()).filter(Boolean))] : [],
    agentDailyLimit: env('WERFT_AGENT_DAILY_LIMIT') ?? '20',
    instanceName: env('WERFT_INSTANCE_NAME') ?? 'Werft',
    defaultLanguage: env('WERFT_LANGUAGE') ?? 'en',
    trashDays: env('WERFT_TRASH_DAYS') ?? '30',
    quarantineDays: env('WERFT_QUARANTINE_DAYS') ?? '30',
    webhookAllowPrivate: env('WERFT_WEBHOOK_ALLOW_PRIVATE') === '1',
    setupKey: env('WERFT_SETUP_KEY')?.trim() ?? null,
    adminEmail: env('WERFT_ADMIN_EMAIL')?.trim().toLowerCase() ?? null,
    trustedOrigins: (env('WERFT_TRUSTED_ORIGINS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    s3: env('WERFT_S3_BUCKET')
      ? {
          endpoint: env('WERFT_S3_ENDPOINT') ?? `https://s3.${env('WERFT_S3_REGION') ?? 'eu-central-1'}.amazonaws.com`,
          region: env('WERFT_S3_REGION') ?? 'eu-central-1',
          bucket: env('WERFT_S3_BUCKET'),
          accessKeyId: env('WERFT_S3_ACCESS_KEY') ?? '',
          secretAccessKey: env('WERFT_S3_SECRET_KEY') ?? '',
          prefix: (env('WERFT_S3_PREFIX') ?? '').replace(/^\/+|\/+$/g, ''),
          pathStyle: (env('WERFT_S3_PATH_STYLE') ?? 'true') !== 'false',
        }
      : null,
    smtp: smtpHost
      ? {
          host: smtpHost,
          port: smtpPort,
          secure: (env('SMTP_SECURE') ?? (smtpPort === 465 ? 'true' : 'false')) === 'true',
          user: env('SMTP_USER') ?? null,
          password: env('SMTP_PASSWORD') ?? null,
          from: env('SMTP_FROM') ?? `Werft <werft@${new URL(publicUrl()).hostname}>`,
        }
      : null,
    imap:
      imapHost && env('WERFT_INTAKE_ADDRESS')
        ? {
            host: imapHost,
            port: imapPort,
            secure: (env('IMAP_SECURE') ?? (imapPort === 993 ? 'true' : 'false')) === 'true',
            user: env('IMAP_USER') ?? '',
            password: env('IMAP_PASSWORD') ?? '',
            mailbox: env('IMAP_MAILBOX') ?? 'INBOX',
            address: env('WERFT_INTAKE_ADDRESS')!.trim().toLowerCase(),
          }
        : null,
  });
  if (!parsed.success) {
    console.error('Startup aborted. Invalid configuration:');
    for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    process.exit(1);
  }
  return { ...parsed.data, isProduction, secretMissing: !secret };
}

export const config = load();
export type Config = typeof config;
