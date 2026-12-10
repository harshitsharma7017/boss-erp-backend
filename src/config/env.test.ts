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
