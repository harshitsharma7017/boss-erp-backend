import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/boss?directConnection=true'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    OTP_DEV_CODE: z
      .string()
      .regex(/^\d{6}$/, 'OTP_DEV_CODE must be 6 digits')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    MEDIA_BASE_URL: z.string().url().default('http://localhost:4000/media/seed'),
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
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  }))
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.OTP_DEV_CODE) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_DEV_CODE'],
        message: 'OTP_DEV_CODE must not be set in production',
      });
    }
  });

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
