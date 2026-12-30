import { WHATSAPP_TEMPLATES } from '../../domain/notifications';
import { GRAPH_URL, metaError, type FetchLike } from './client';

interface Reply {
  data?: { name?: string; status?: string; category?: string; language?: string }[];
  status?: string;
  category?: string;
  error?: { code?: unknown; message?: unknown };
}

/**
 * Prints each template's status and category (Meta may recategorise one) and, unless `check`, creates
 * the missing ones. Returns false if any request failed. Nothing it prints contains the token.
 */
export async function syncTemplates(
  cfg: { accessToken: string; businessAccountId: string },
  opts: { check: boolean; log: (line: string) => void; fetchImpl?: FetchLike },
): Promise<boolean> {
  const { check, fetchImpl = fetch } = opts;
  const log = (line: string) => opts.log(line.replaceAll(cfg.accessToken, '[token]'));
  const base = `${GRAPH_URL}/${cfg.businessAccountId}/message_templates`;
  const call = async (url: string, body?: object): Promise<Reply> => {
    const res = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    const reply = (await res.json()) as Reply;
    if (!res.ok || reply.error) {
      throw new Error(metaError(reply.error?.code, reply.error?.message));
    }
    return reply;
  };

  let ok = true;
  for (const t of Object.values(WHATSAPP_TEMPLATES)) {
    try {
      const list = await call(`${base}?name=${t.name}&fields=name,status,category,language`);
      // Meta's name filter also matches longer names.
      const found = list.data?.find((x) => x.name === t.name && x.language === 'en');
      if (found) {
        log(`${t.name}: ${found.status} ${found.category}`);
      } else if (check) {
        log(`${t.name}: missing`);
      } else {
        const made = await call(base, {
          name: t.name,
          language: 'en',
          category: 'UTILITY',
          components: [{ type: 'BODY', text: t.body, example: { body_text: [t.example] } }],
        });
        log(`${t.name}: created, ${made.status} ${made.category}`);
      }
    } catch (err) {
      ok = false;
      // Only our own `meta_...` text: another error's message could quote the request headers.
      const message = (err as Error).message;
      log(`${t.name}: ${message.startsWith('meta_') ? message : 'request failed'}`);
    }
  }
  return ok;
}
