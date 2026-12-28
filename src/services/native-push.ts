import { connect } from 'node:http2';
import { SignJWT, importPKCS8 } from 'jose';
import type { Env } from '../config/env';
import type { PushText } from '../domain/notifications/render';

/** 'gone' = the provider says the token no longer exists, so it is deleted. Other failures throw. */
export type NativeResult = 'sent' | 'gone';
export type NativeSender = (token: string, text: PushText) => Promise<NativeResult>;

export class NativePushError extends Error {}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * FCM HTTP v1 for Android. A service-account JWT is exchanged for an OAuth access token, cached until a
 * minute before it expires.
 */
export function createFcmSender(
  cfg: NonNullable<Env['fcm']>,
  fetchImpl: FetchLike = fetch,
): NativeSender {
  let cached: { token: string; until: number } | null = null;

  async function accessToken(): Promise<string> {
    if (cached && Date.now() < cached.until) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(cfg.clientEmail)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(await importPKCS8(cfg.privateKey, 'RS256'));
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!res.ok) throw new NativePushError(`fcm auth ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 };
    return cached.token;
  }

  return async (token, text) => {
    const res = await fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await accessToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: text.title, body: text.body },
            data: { url: text.url, tag: text.tag },
            android: { priority: 'HIGH', ttl: '3600s', notification: { tag: text.tag } },
          },
        }),
      },
    );
    if (res.ok) return 'sent';
    const detail = await res.text().catch(() => '');
    if (
      res.status === 404 ||
      (res.status === 400 && /UNREGISTERED|registration token/i.test(detail))
    ) {
      return 'gone';
    }
    if (res.status === 401) cached = null;
    throw new NativePushError(`fcm ${res.status}`);
  };
}

export type ApnsPost = (
  host: string,
  path: string,
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: string }>;

/** One HTTP/2 request to APNs; the session is closed after it. */
const http2Post: ApnsPost = (host, path, headers, body) =>
  new Promise((resolve, reject) => {
    const session = connect(`https://${host}`);
    session.on('error', reject);
    const req = session.request({ ':method': 'POST', ':path': path, ...headers });
    let status = 0;
    let data = '';
    req.setEncoding('utf8');
    req.on('response', (h) => (status = Number(h[':status'])));
    req.on('data', (chunk: string) => (data += chunk));
    req.on('end', () => {
      session.close();
      resolve({ status, body: data });
    });
    req.on('error', (err) => {
      session.close();
      reject(err);
    });
    req.setTimeout(10_000, () => req.close());
    req.end(body);
  });

/** APNs with a .p8 token key for iOS. The provider JWT is reused for 50 minutes (Apple allows 20 to 60). */
export function createApnsSender(
  cfg: NonNullable<Env['apns']>,
  post: ApnsPost = http2Post,
): NativeSender {
  let cached: { jwt: string; until: number } | null = null;
  const host = cfg.production ? 'api.push.apple.com' : 'api.sandbox.push.apple.com';

  async function providerToken(): Promise<string> {
    if (cached && Date.now() < cached.until) return cached.jwt;
    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: cfg.keyId })
      .setIssuer(cfg.teamId)
      .setIssuedAt()
      .sign(await importPKCS8(cfg.privateKey, 'ES256'));
    cached = { jwt, until: Date.now() + 50 * 60 * 1000 };
    return jwt;
  }

  return async (token, text) => {
    const res = await post(
      host,
      `/3/device/${encodeURIComponent(token)}`,
      {
        authorization: `bearer ${await providerToken()}`,
        'apns-topic': cfg.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600),
        'apns-collapse-id': text.tag.slice(0, 64),
      },
      JSON.stringify({
        aps: { alert: { title: text.title, body: text.body }, sound: 'default' },
        url: text.url,
      }),
    );
    if (res.status === 200) return 'sent';
    if (
      res.status === 410 ||
      (res.status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(res.body))
    ) {
      return 'gone';
    }
    if (res.status === 403) cached = null;
    throw new NativePushError(`apns ${res.status}`);
  };
}

export type NativeSenders = Partial<Record<'android' | 'ios', NativeSender>>;

export function nativeSendersFor(env: Pick<Env, 'fcm' | 'apns'>): NativeSenders {
  return {
    ...(env.fcm ? { android: createFcmSender(env.fcm) } : {}),
    ...(env.apns ? { ios: createApnsSender(env.apns) } : {}),
  };
}
