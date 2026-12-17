import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMessageChannel } from './factory';

describe('message channel seam (FIN-12)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is disabled and skips every send, without any outbound request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const channel = createMessageChannel();
    expect(channel.enabled()).toBe(false);
    expect(['whatsapp', 'sms']).toContain(channel.name);
    const result = await channel.send({
      id: 'n1',
      userId: 'u1',
      type: 'renewal_reminder',
      payload: {},
    });
    expect(result).toEqual({ status: 'skipped' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
