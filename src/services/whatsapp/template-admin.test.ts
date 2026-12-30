import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from './client';
import { syncTemplates } from './template-admin';

const TOKEN = 'EAAG-secret-token';
const cfg = { accessToken: TOKEN, businessAccountId: '777' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** `boss_shift_changed` exists; `boss_request_decided` only in another language or longer name. */
const meta = () =>
  vi.fn<FetchLike>(async (url, init) => {
    if (init.method === 'POST') return json({ status: 'PENDING', category: 'UTILITY' });
    const name = new URL(url).searchParams.get('name')!;
    const row = { status: 'APPROVED', category: 'MARKETING' };
    if (name === 'boss_shift_changed') return json({ data: [{ ...row, name, language: 'en' }] });
    return json({
      data: [
        { ...row, name, language: 'hi' },
        { ...row, name: `${name}_old`, language: 'en' },
      ],
    });
  });

const run = async (check: boolean, fetchImpl: FetchLike) => {
  const lines: string[] = [];
  const ok = await syncTemplates(cfg, { check, fetchImpl, log: (l) => lines.push(l) });
  return { ok, lines };
};

describe('whatsapp:templates', () => {
  it('WA-17: creates only the missing templates and prints status and category', async () => {
    const fetchImpl = meta();
    const { ok, lines } = await run(false, fetchImpl);
    expect(ok).toBe(true);
    const posts = fetchImpl.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(posts.map(([, init]) => JSON.parse(init.body as string).name)).toEqual([
      'boss_request_decided',
      'boss_membership_ending',
      'boss_membership_ended',
    ]);
    expect(JSON.parse(posts[0]![1].body as string)).toMatchObject({
      language: 'en',
      category: 'UTILITY',
      components: [{ type: 'BODY', example: { body_text: [expect.any(Array)] } }],
    });
    expect(lines[0]).toBe('boss_shift_changed: APPROVED MARKETING');
    expect(lines[1]).toBe('boss_request_decided: created, PENDING UTILITY');
  });

  it('WA-17: --check never POSTs', async () => {
    const fetchImpl = meta();
    const { lines } = await run(true, fetchImpl);
    expect(fetchImpl.mock.calls.map(([, init]) => init.method)).toEqual([
      'GET',
      'GET',
      'GET',
      'GET',
    ]);
    expect(lines[1]).toBe('boss_request_decided: missing');
  });

  it('never prints the token, whatever fails or comes back', async () => {
    for (const fetchImpl of [
      async () => json({ error: { code: 190, message: `Bad token ${TOKEN}` } }, 401),
      async (): Promise<Response> => {
        throw new TypeError(`invalid header value Bearer ${TOKEN}`);
      },
      async () => new Response(`<html>${TOKEN}</html>`),
      async () => json({ data: [{ name: 'boss_shift_changed', language: 'en', status: TOKEN }] }),
    ] satisfies FetchLike[]) {
      const { lines } = await run(true, fetchImpl);
      expect(lines).toHaveLength(4);
      expect(lines.join('\n')).not.toContain(TOKEN);
    }
  });
});
