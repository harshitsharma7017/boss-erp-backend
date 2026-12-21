import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CALL_SETTINGS_DEFAULT } from '../contract';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { CallLog } from './call-log';
import { CallSettingsModel } from './call-settings';
import { CallTranscript } from './call-transcript';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([
    CallLog.syncIndexes(),
    CallTranscript.syncIndexes(),
    CallSettingsModel.syncIndexes(),
  ]);
});
afterAll(closeTestDb);

const log = (providerCallId: string, over: Partial<{ callerTail: string }> = {}) => ({
  provider: 'generic',
  providerCallId,
  startedAt: new Date('2026-12-18T05:00:00Z'),
  callerTail: '1031',
  outcome: 'lead' as const,
  leadStatus: 'created' as const,
  receivedAt: new Date('2026-12-18T05:05:00Z'),
  purgeAt: new Date('2027-06-16T05:05:00Z'),
  ...over,
});

describe('call models (RB-66)', () => {
  it('call_logs: unique per provider and call id, a purgeAt TTL and a newest-first index', async () => {
    const indexes = await CallLog.collection.indexes();
    expect(
      indexes.find((i) => i.unique && i.key.provider === 1 && i.key.providerCallId === 1),
    ).toBeDefined();
    expect(indexes.find((i) => i.key.purgeAt === 1)?.expireAfterSeconds).toBe(0);
    expect(indexes.find((i) => i.key.receivedAt === -1 && i.key._id === -1)).toBeDefined();
    await CallLog.create(log('a'));
    await expect(CallLog.create(log('a'))).rejects.toMatchObject({ code: 11000 });
    await CallLog.create(log('b'));
  });

  it('call_logs: holds at most 4 digits of the caller number', async () => {
    await expect(CallLog.create(log('c', { callerTail: '919000771031' }))).rejects.toThrow();
    await expect(CallLog.create(log('d', { callerTail: '+9190007' }))).rejects.toThrow();
  });

  it('call_transcripts: one per call and a 30-day TTL', async () => {
    const indexes = await CallTranscript.collection.indexes();
    expect(indexes.find((i) => i.key.createdAt === 1)?.expireAfterSeconds).toBe(30 * 86_400);
    const callLogId = new Types.ObjectId();
    const base = { callLogId, lines: [{ from: 'caller', text: 'hi' }], createdAt: new Date() };
    await CallTranscript.create(base);
    await expect(CallTranscript.create(base)).rejects.toMatchObject({ code: 11000 });
  });

  it('call_settings: defaults are off, with the AI and recording greeting', async () => {
    const row = new CallSettingsModel({});
    expect(row.enabled).toBe(false);
    expect(row.hoursFrom).toBe('06:00');
    expect(row.handoff).toBe('front_desk');
    expect(row.greeting).toBe(CALL_SETTINGS_DEFAULT.greeting);
    expect(CALL_SETTINGS_DEFAULT.greeting).toMatch(/recorded/);
  });
});
