import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audit } from './lib/audit';
import { AuditLog } from './models/audit-log';
import { closeTestDb, connectTestDb } from './test/helpers';

beforeAll(async () => {
  await connectTestDb();
  await AuditLog.createCollection();
  await AuditLog.syncIndexes();
});
afterAll(closeTestDb);

describe('audit log', () => {
  it('writes an entry with before and after and a timestamp', async () => {
    const actorId = new mongoose.Types.ObjectId();
    const entityId = new mongoose.Types.ObjectId();
    await audit({
      actorId,
      action: 'roster.entry.update',
      entity: 'rosterEntry',
      entityId,
      before: { shift: 'MORNING' },
      after: { shift: 'EVENING' },
    });
    const found = await AuditLog.find({ entity: 'rosterEntry', entityId }).lean();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ action: 'roster.entry.update', before: { shift: 'MORNING' } });
    expect(found[0]!.at).toBeInstanceOf(Date);
  });

  it('has the (entity, entityId) index', async () => {
    const indexes = await AuditLog.collection.indexes();
    expect(indexes.some((i) => JSON.stringify(i.key) === '{"entity":1,"entityId":1}')).toBe(true);
  });

  it('leaves no entry when the surrounding transaction aborts', async () => {
    const entityId = new mongoose.Types.ObjectId();
    const session = await mongoose.startSession();
    await expect(
      session.withTransaction(async () => {
        await audit(
          {
            actorId: new mongoose.Types.ObjectId(),
            action: 'request.approve',
            entity: 'request',
            entityId,
          },
          { session },
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await session.endSession();
    expect(await AuditLog.countDocuments({ entityId })).toBe(0);
  });

  it('keeps the entry when the transaction commits', async () => {
    const entityId = new mongoose.Types.ObjectId();
    const session = await mongoose.startSession();
    await session.withTransaction(async () => {
      await audit(
        {
          actorId: new mongoose.Types.ObjectId(),
          action: 'request.approve',
          entity: 'request',
          entityId,
        },
        { session },
      );
    });
    await session.endSession();
    expect(await AuditLog.countDocuments({ entityId })).toBe(1);
  });
});
