import { z } from 'zod';
import { CALL_PROVIDERS } from '../contract/schemas/calls';

const optionalString = () =>
  z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined));

const DEV_SCAN_QR_SECRET = 'dev-only-scan-qr-secret-change-me-0123456789';

const sendToList = (v: string) => v.split(',').map((n) => n.trim());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/boss?directConnection=true'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    /** Password given to every seeded user; read only by `npm run seed`. */
    SEED_PASSWORD: z
      .string()
      .min(10)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    /** Comma-separated CORS allowlist of web origins (scheme + host + port, no path). */
    WEB_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      ),
    /** Origins of the Capacitor apps (bearer sessions, no cookies). Android serves https://localhost, iOS capacitor://localhost. */
    NATIVE_ORIGINS: z
      .string()
      .default('capacitor://localhost,https://localhost')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      ),
    /** Parent domain for the session and CSRF cookies (e.g. .example.in). Unset = host-only. */
    COOKIE_DOMAIN: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined)),
    /** Secure flag for cookies. Defaults to true in production, false otherwise. */
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true')),
    /** Redis for BullMQ jobs. Unset = no queue: pushes are marked skipped, nothing else changes. */
    REDIS_URL: optionalString(),
    /** inline = workers run inside the API process; off = none. Default: inline in development with Redis. */
    RUN_WORKERS: z.enum(['inline', 'off']).optional(),
    /** Web push (VAPID). All three or none; push is disabled when missing. */
    VAPID_PUBLIC_KEY: optionalString(),
    VAPID_PRIVATE_KEY: optionalString(),
    VAPID_SUBJECT: optionalString(),
    /** Native push to Android through FCM HTTP v1: a Firebase service account. All three or none. */
    FCM_PROJECT_ID: optionalString(),
    FCM_CLIENT_EMAIL: optionalString(),
    /** The service account's PEM private key; literal \n sequences are turned into newlines. */
    FCM_PRIVATE_KEY: optionalString(),
    /** Native push to iOS through APNs with a .p8 token key. All four or none. */
    APNS_KEY_ID: optionalString(),
    APNS_TEAM_ID: optionalString(),
    /** The .p8 key's PEM text; literal \n sequences are turned into newlines. */
    APNS_PRIVATE_KEY: optionalString(),
    /** The iOS app's bundle id, sent as apns-topic. */
    APNS_BUNDLE_ID: optionalString(),
    /** true = api.push.apple.com (App Store and TestFlight builds); false = the sandbox (Xcode builds). */
    APNS_PRODUCTION: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** Secret for the gym check-in QR. Required in production; development and test have a default. */
    SCAN_QR_SECRET: optionalString(),
    /** Only `local` is built. S3-compatible storage waits for the owner's provider choice (open question 33). */
    MEDIA_STORE: z.enum(['local']).default('local'),
    /** Folder for stored images. Relative paths are resolved against the working directory. */
    MEDIA_DIR: z.string().min(1).default('.media'),
    /** Base for returned image URLs. Unset = root-relative /media/u (same origin or the Vite proxy). */
    MEDIA_PUBLIC_URL: optionalString(),
    /** Server-only Google key for Diet photo estimates. Never logged, never in the contract. Unset = AI off. */
    GEMINI_API_KEY: optionalString(),
    /** The Gemini model id. The pattern keeps anything but a model name out of the request URL. */
    GEMINI_MODEL: z
      .string()
      .regex(/^[a-z0-9.-]{3,64}$/, 'GEMINI_MODEL must be a model id such as gemini-3.5-flash-lite')
      .default('gemini-3.5-flash-lite'),
    /** A fixed fake estimate for e2e and scratch stacks. Never with a key, never in production. */
    DIET_AI_STUB: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true')),
    /**
     * Comma-separated origins of the public website allowed to send enquiries (scheme + host + port,
     * no path). Unset = the public enquiry endpoint is off (404).
     */
    PUBLIC_SITE_ORIGINS: z
      .string()
      .optional()
      .transform((v) =>
        (v ?? '')
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      ),
    /** How many reverse proxies sit in front of the API (Express `trust proxy` hop count). 0 = none. */
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    /** The AI-receptionist call provider adapter. Unset = the call webhook is off (404). */
    CALLS_PROVIDER: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.enum(CALL_PROVIDERS).optional(),
    ),
    /** Shared secret that signs the call webhook. At least 32 characters; never logged. */
    CALLS_WEBHOOK_SECRET: optionalString(),
    /** WhatsApp Cloud API (docs/whatsapp-plan.md). The first five together, with REDIS_URL, or none. */
    WHATSAPP_PHONE_NUMBER_ID: optionalString(),
    /** Server-only; never logged or returned. */
    WHATSAPP_ACCESS_TOKEN: optionalString(),
    /** Signs the delivery webhook. */
    WHATSAPP_APP_SECRET: optionalString(),
    /** Chosen by us; Meta sends it back in the webhook handshake. */
    WHATSAPP_VERIFY_TOKEN: optionalString(),
    /** "all", or the only numbers (+91..., comma-separated) that may be messaged. */
    WHATSAPP_SEND_TO: optionalString(),
    /** Only for `npm run whatsapp:templates`. */
    WHATSAPP_BUSINESS_ACCOUNT_ID: optionalString(),
    SCAN_LOCATION_ID: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[\w-]+$/)
      .default('main'),
  })
  .superRefine((env, ctx) => {
    const vapid = [env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT];
    if (vapid.some(Boolean) && !vapid.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['VAPID_PUBLIC_KEY'],
        message: 'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must be set together',
      });
    }
    if (env.SCAN_QR_SECRET !== undefined && env.SCAN_QR_SECRET.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['SCAN_QR_SECRET'],
        message: 'SCAN_QR_SECRET must be at least 32 characters',
      });
    }
    if (env.GEMINI_API_KEY !== undefined && env.GEMINI_API_KEY.length < 20) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY must be at least 20 characters',
      });
    }
    if (env.DIET_AI_STUB === true && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['DIET_AI_STUB'],
        message: 'DIET_AI_STUB is not allowed in production',
      });
    }
    if (env.DIET_AI_STUB === true && env.GEMINI_API_KEY !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['DIET_AI_STUB'],
        message: 'Set GEMINI_API_KEY or DIET_AI_STUB, not both',
      });
    }
    if (Boolean(env.CALLS_PROVIDER) !== Boolean(env.CALLS_WEBHOOK_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALLS_PROVIDER'],
        message: 'CALLS_PROVIDER and CALLS_WEBHOOK_SECRET must be set together',
      });
    }
    if (env.CALLS_WEBHOOK_SECRET !== undefined && env.CALLS_WEBHOOK_SECRET.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALLS_WEBHOOK_SECRET'],
        message: 'CALLS_WEBHOOK_SECRET must be at least 32 characters',
      });
    }
    const whatsapp = [
      env.WHATSAPP_PHONE_NUMBER_ID,
      env.WHATSAPP_ACCESS_TOKEN,
      env.WHATSAPP_APP_SECRET,
      env.WHATSAPP_VERIFY_TOKEN,
      env.WHATSAPP_SEND_TO,
    ];
    if (whatsapp.some(Boolean)) {
      if (!whatsapp.every(Boolean)) {
        ctx.addIssue({
          code: 'custom',
          path: ['WHATSAPP_PHONE_NUMBER_ID'],
          message:
            'WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN and WHATSAPP_SEND_TO must be set together',
        });
      }
      if (!env.REDIS_URL) {
        ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'WhatsApp needs REDIS_URL' });
      }
    }
    for (const name of ['WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'] as const) {
      if (env[name] !== undefined && env[name].length < 16) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} must be at least 16 characters`,
        });
      }
    }
    // Easy to mix up with the phone number itself, and both go into request URLs.
    for (const name of ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID'] as const) {
      if (env[name] !== undefined && !/^\d+$/.test(env[name])) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} must be the numeric ID shown in the Meta app, not a phone number`,
        });
      }
    }
    if (
      env.WHATSAPP_SEND_TO !== undefined &&
      env.WHATSAPP_SEND_TO !== 'all' &&
      !sendToList(env.WHATSAPP_SEND_TO).every((n) => /^\+[1-9]\d{7,14}$/.test(n))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_SEND_TO'],
        message: 'WHATSAPP_SEND_TO must be "all" or a comma-separated list of +91... numbers',
      });
    }
    for (const o of env.PUBLIC_SITE_ORIGINS) {
      let ok = false;
      try {
        const u = new URL(o);
        ok = (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === o;
      } catch {
        // not a URL
      }
      if (!ok) {
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_SITE_ORIGINS'],
          message: 'PUBLIC_SITE_ORIGINS must list origins such as https://example.in, no path',
        });
        break;
      }
    }
    if (env.NODE_ENV === 'production' && env.SCAN_QR_SECRET === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['SCAN_QR_SECRET'],
        message: 'SCAN_QR_SECRET is required in production',
      });
    }
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    RUN_WORKERS:
      env.RUN_WORKERS ?? (env.NODE_ENV === 'development' && env.REDIS_URL ? 'inline' : 'off'),
    SCAN_QR_SECRET: env.SCAN_QR_SECRET ?? DEV_SCAN_QR_SECRET,
    mediaPublicBase: (env.MEDIA_PUBLIC_URL ?? '/media/u').replace(/\/+$/, ''),
    dietAi: (env.GEMINI_API_KEY ? 'gemini' : env.DIET_AI_STUB ? 'stub' : 'off') as
      'gemini' | 'stub' | 'off',
    publicSiteOrigins: env.PUBLIC_SITE_ORIGINS,
    calls: {
      provider: env.CALLS_PROVIDER ?? null,
      configured: Boolean(env.CALLS_PROVIDER && env.CALLS_WEBHOOK_SECRET),
    },
    pushEnabled: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT),
    whatsapp:
      env.WHATSAPP_PHONE_NUMBER_ID &&
      env.WHATSAPP_ACCESS_TOKEN &&
      env.WHATSAPP_APP_SECRET &&
      env.WHATSAPP_VERIFY_TOKEN &&
      env.WHATSAPP_SEND_TO
        ? {
            phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
            accessToken: env.WHATSAPP_ACCESS_TOKEN,
            appSecret: env.WHATSAPP_APP_SECRET,
            verifyToken: env.WHATSAPP_VERIFY_TOKEN,
            sendTo:
              env.WHATSAPP_SEND_TO === 'all' ? ('all' as const) : sendToList(env.WHATSAPP_SEND_TO),
            businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? null,
          }
        : null,
    fcm:
      env.FCM_PROJECT_ID && env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY
        ? {
            projectId: env.FCM_PROJECT_ID,
            clientEmail: env.FCM_CLIENT_EMAIL,
            privateKey: env.FCM_PRIVATE_KEY.replace(/\\n/g, '\n'),
          }
        : null,
    apns:
      env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_PRIVATE_KEY && env.APNS_BUNDLE_ID
        ? {
            keyId: env.APNS_KEY_ID,
            teamId: env.APNS_TEAM_ID,
            privateKey: env.APNS_PRIVATE_KEY.replace(/\\n/g, '\n'),
            bundleId: env.APNS_BUNDLE_ID,
            production: env.APNS_PRODUCTION,
          }
        : null,
  }));

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment: ${details}`);
  }
  return parsed.data;
}
