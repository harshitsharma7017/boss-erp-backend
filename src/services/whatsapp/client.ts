import type { TemplateName } from '../../domain/notifications';

export const GRAPH_URL = 'https://graph.facebook.com/v27.0';
const TIMEOUT_MS = 10_000;

export type SendOutcome =
  { kind: 'accepted'; messageId: string } | { kind: 'retry' | 'failed'; error: string };

export type WhatsAppSender = (
  to: string,
  t: { name: TemplateName; params: string[] },
) => Promise<SendOutcome>;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Meta reply codes that say the message was not taken and may be tried again. */
const RETRY_CODES = new Set([2, 4, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 2494100]);
/** Errors that mean the request never reached Meta. */
const NEVER_CONNECTED = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** `meta_<code> <title>` without phone numbers or other long digit runs, at most 120 characters. */
export function metaError(code: unknown, title: unknown): string {
  const text = typeof title === 'string' ? title.replace(/\+?\d(?:[\s().-]?\d){6,}/g, '#') : '';
  return `meta_${typeof code === 'number' ? code : 'unknown'} ${text}`.trim().slice(0, 120);
}

interface MetaReply {
  messages?: { id?: unknown }[];
  error?: { code?: unknown; title?: unknown; message?: unknown };
}

/**
 * Sends one approved template. Never throws. `retry` only when Meta certainly did not take the
 * message; anything unclear is `failed`, so nobody gets it twice.
 */
export function createWhatsAppSender(
  cfg: { phoneNumberId: string; accessToken: string },
  fetchImpl: FetchLike = fetch,
): WhatsAppSender {
  return async (to, t) => {
    try {
      const res = await fetchImpl(`${GRAPH_URL}/${cfg.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'template',
          template: {
            name: t.name,
            language: { code: 'en' },
            components: [
              { type: 'body', parameters: t.params.map((text) => ({ type: 'text', text })) },
            ],
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS), // also covers reading the body
      });
      const raw = await res.text();
      let body: MetaReply | null = null;
      try {
        body = JSON.parse(raw) as MetaReply | null;
      } catch {
        // not JSON: an unclear answer
      }
      const id = body?.messages?.[0]?.id;
      if (res.ok && typeof id === 'string' && id) return { kind: 'accepted', messageId: id };
      const code = body?.error?.code;
      if (typeof code !== 'number') {
        return { kind: 'failed', error: res.ok ? 'no_message_id' : `http_${res.status}` };
      }
      const retry = RETRY_CODES.has(code) || res.status === 429 || res.status >= 500;
      return {
        kind: retry ? 'retry' : 'failed',
        error: metaError(code, body!.error!.title ?? body!.error!.message),
      };
    } catch (err) {
      // The error itself is never kept: its message can quote the request, token included.
      const { name, cause } = err as { name?: string; cause?: { code?: string } };
      if (cause?.code && NEVER_CONNECTED.has(cause.code)) {
        return { kind: 'retry', error: cause.code };
      }
      return { kind: 'failed', error: name === 'TimeoutError' ? 'timeout' : 'network_error' };
    }
  };
}
