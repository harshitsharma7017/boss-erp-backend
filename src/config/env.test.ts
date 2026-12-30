import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const base = { JWT_SECRET: 'x'.repeat(32) };

describe('sprint 2 env', () => {
  it('defaults: no workers in test, QR secret has a dev default, push off', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.RUN_WORKERS).toBe('off');
    expect(env.SCAN_QR_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.SCAN_LOCATION_ID).toBe('main');
    expect(env.pushEnabled).toBe(false);
  });

  it('runs workers inline in development when Redis is set', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'development', REDIS_URL: 'redis://x' }).RUN_WORKERS).toBe(
      'inline',
    );
    expect(loadEnv({ ...base, NODE_ENV: 'development' }).RUN_WORKERS).toBe('off');
  });

  it('needs all VAPID values or none', () => {
    expect(() => loadEnv({ ...base, VAPID_PUBLIC_KEY: 'a' })).toThrow(/VAPID/);
    const env = loadEnv({
      ...base,
      VAPID_PUBLIC_KEY: 'a',
      VAPID_PRIVATE_KEY: 'b',
      VAPID_SUBJECT: 'mailto:a@b.c',
    });
    expect(env.pushEnabled).toBe(true);
  });

  it('requires a long QR secret in production', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/SCAN_QR_SECRET/);
    expect(() => loadEnv({ ...base, SCAN_QR_SECRET: 'short' })).toThrow(/32/);
  });
});

describe('media env', () => {
  it('defaults to local disk and a root-relative public base', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.MEDIA_STORE).toBe('local');
    expect(env.MEDIA_DIR).toBe('.media');
    expect(env.mediaPublicBase).toBe('/media/u');
  });

  it('trims trailing slashes from an absolute public base and rejects unknown stores', () => {
    expect(
      loadEnv({ ...base, MEDIA_PUBLIC_URL: 'https://cdn.example.in/m/' }).mediaPublicBase,
    ).toBe('https://cdn.example.in/m');
    expect(() => loadEnv({ ...base, MEDIA_STORE: 's3' })).toThrow(/MEDIA_STORE/);
  });
});

describe('diet env', () => {
  const key = 'k'.repeat(24);

  it('defaults: model gemini-3.5-flash-lite and AI off without a key', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(env.dietAi).toBe('off');
    expect(loadEnv({ ...base, GEMINI_API_KEY: '' }).dietAi).toBe('off');
  });

  it('a key turns Gemini on; the stub turns the stub on', () => {
    expect(loadEnv({ ...base, GEMINI_API_KEY: key }).dietAi).toBe('gemini');
    expect(loadEnv({ ...base, DIET_AI_STUB: 'true' }).dietAi).toBe('stub');
    expect(loadEnv({ ...base, DIET_AI_STUB: 'false' }).dietAi).toBe('off');
  });

  it('rejects a short key and a model id that could change the URL path', () => {
    expect(() => loadEnv({ ...base, GEMINI_API_KEY: 'short' })).toThrow(/GEMINI_API_KEY/);
    expect(() => loadEnv({ ...base, GEMINI_MODEL: 'a/../b' })).toThrow(/GEMINI_MODEL/);
    expect(() => loadEnv({ ...base, GEMINI_MODEL: 'Gemini 3' })).toThrow(/GEMINI_MODEL/);
    expect(loadEnv({ ...base, GEMINI_MODEL: 'gemini-3.5-flash' }).GEMINI_MODEL).toBe(
      'gemini-3.5-flash',
    );
  });

  it('rejects the stub together with a key, and the stub in production', () => {
    expect(() => loadEnv({ ...base, DIET_AI_STUB: 'true', GEMINI_API_KEY: key })).toThrow(
      /not both/,
    );
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        SCAN_QR_SECRET: 'q'.repeat(32),
        DIET_AI_STUB: 'true',
      }),
    ).toThrow(/DIET_AI_STUB/);
  });
});

describe('remaining-backend env: public site', () => {
  it('is off by default, with no proxy hops', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.publicSiteOrigins).toEqual([]);
    expect(env.TRUST_PROXY).toBe(0);
  });

  it('reads a comma-separated origin list and trims trailing slashes', () => {
    const env = loadEnv({
      ...base,
      NODE_ENV: 'test',
      PUBLIC_SITE_ORIGINS: 'https://a.example/, http://localhost:5174 ',
      TRUST_PROXY: '2',
    });
    expect(env.publicSiteOrigins).toEqual(['https://a.example', 'http://localhost:5174']);
    expect(env.TRUST_PROXY).toBe(2);
  });

  it('treats an empty value as off', () => {
    expect(
      loadEnv({ ...base, NODE_ENV: 'test', PUBLIC_SITE_ORIGINS: '' }).publicSiteOrigins,
    ).toEqual([]);
  });

  it.each(['example.in', 'https://a.example/path', 'ftp://a.example'])(
    'rejects %s as an origin',
    (bad) => {
      expect(() => loadEnv({ ...base, NODE_ENV: 'test', PUBLIC_SITE_ORIGINS: bad })).toThrow(
        /PUBLIC_SITE_ORIGINS/,
      );
    },
  );

  it.each(['-1', '11', 'x', '1.5'])('rejects TRUST_PROXY=%s', (bad) => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'test', TRUST_PROXY: bad })).toThrow(/TRUST_PROXY/);
  });
});

describe('remaining-backend env: AI calls (RB-60)', () => {
  const secret = 's'.repeat(32);

  it('is off by default', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.calls).toEqual({ provider: null, configured: false });
  });

  it('is configured with a known provider and a 32-character secret', () => {
    const env = loadEnv({
      ...base,
      NODE_ENV: 'test',
      CALLS_PROVIDER: 'generic',
      CALLS_WEBHOOK_SECRET: secret,
    });
    expect(env.calls).toEqual({ provider: 'generic', configured: true });
  });

  it('treats empty values as unset', () => {
    const env = loadEnv({
      ...base,
      NODE_ENV: 'test',
      CALLS_PROVIDER: '',
      CALLS_WEBHOOK_SECRET: '',
    });
    expect(env.calls.configured).toBe(false);
  });

  it('refuses a provider without a secret, and a secret without a provider', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'test', CALLS_PROVIDER: 'generic' })).toThrow(
      /CALLS_PROVIDER/,
    );
    expect(() => loadEnv({ ...base, NODE_ENV: 'test', CALLS_WEBHOOK_SECRET: secret })).toThrow(
      /CALLS_PROVIDER/,
    );
  });

  it('refuses a secret under 32 characters, without echoing it', () => {
    const short = 'shortsecret-shortsecret';
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'test',
        CALLS_PROVIDER: 'generic',
        CALLS_WEBHOOK_SECRET: short,
      }),
    ).toThrow(/CALLS_WEBHOOK_SECRET must be at least 32/);
    try {
      loadEnv({
        ...base,
        NODE_ENV: 'test',
        CALLS_PROVIDER: 'generic',
        CALLS_WEBHOOK_SECRET: short,
      });
    } catch (e) {
      expect(String(e)).not.toContain(short);
    }
  });

  it('refuses an unknown provider', () => {
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: 'test',
        CALLS_PROVIDER: 'exotel',
        CALLS_WEBHOOK_SECRET: secret,
      }),
    ).toThrow(/CALLS_PROVIDER/);
  });
});

describe('WhatsApp env (WA-02)', () => {
  const wa = {
    REDIS_URL: 'redis://x',
    WHATSAPP_PHONE_NUMBER_ID: '1234567890',
    WHATSAPP_ACCESS_TOKEN: 'secret-token-value',
    WHATSAPP_APP_SECRET: 'app-secret-0123456789',
    WHATSAPP_VERIFY_TOKEN: 'verify-token-0123456789',
    WHATSAPP_SEND_TO: '+919000000001, +919000000002',
  };
  const fails = (over: Record<string, string | undefined>) => {
    try {
      loadEnv({ ...base, ...wa, ...over });
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error('expected the environment to be rejected');
  };

  it('WA-01: is off when nothing is set, and a WABA id alone is allowed', () => {
    expect(loadEnv({ ...base }).whatsapp).toBeNull();
    expect(loadEnv({ ...base, WHATSAPP_BUSINESS_ACCOUNT_ID: '9' }).whatsapp).toBeNull();
  });

  it('derives the config, with a list or "all"', () => {
    expect(loadEnv({ ...base, ...wa }).whatsapp).toEqual({
      phoneNumberId: '1234567890',
      accessToken: 'secret-token-value',
      appSecret: 'app-secret-0123456789',
      verifyToken: 'verify-token-0123456789',
      sendTo: ['+919000000001', '+919000000002'],
      businessAccountId: null,
    });
    expect(loadEnv({ ...base, ...wa, WHATSAPP_SEND_TO: 'all' }).whatsapp!.sendTo).toBe('all');
  });

  it('rejects partial config, a missing SEND_TO and missing Redis without echoing values', () => {
    for (const name of Object.keys(wa)) {
      const message = fails({ [name]: undefined });
      expect(message).not.toContain('secret-token-value');
      expect(message).not.toContain('app-secret-0123456789');
      expect(message).not.toContain('9000000001');
    }
    expect(fails({ WHATSAPP_SEND_TO: '' })).toMatch(/set together/);
  });

  it.each([
    'all,+919000000001',
    'ALL',
    '919000000001',
    '+91 90000 00001',
    '+919000000001,',
    ',',
    '*',
  ])('rejects SEND_TO %j without echoing it', (value) => {
    const message = fails({ WHATSAPP_SEND_TO: value });
    expect(message).toContain('WHATSAPP_SEND_TO');
    expect(message).not.toContain('9000000001');
  });

  it.each(['+919000000001', '12345/messages', '123 456'])('rejects %j as a Meta id', (value) => {
    for (const name of ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID']) {
      const message = fails({ [name]: value });
      expect(message).toContain(`${name} must be the numeric ID`);
      expect(message).not.toContain(value);
    }
  });

  it('wants 16 characters for the app secret and the verify token', () => {
    expect(fails({ WHATSAPP_APP_SECRET: 'short-one' })).not.toContain('short-one');
    expect(fails({ WHATSAPP_VERIFY_TOKEN: 'short-two' })).not.toContain('short-two');
  });
});
