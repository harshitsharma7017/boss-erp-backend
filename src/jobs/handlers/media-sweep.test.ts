import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Media } from '../../models/media';
import { LocalDiskMediaStore } from '../../services/media/local-store';
import { processImage } from '../../services/media/process-image';
import { makeJpeg, tempMediaDir } from '../../test/media-fixtures';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { runMediaSweep } from './media-sweep';

let dir: string;
let cleanup: () => Promise<void>;
let store: LocalDiskMediaStore;
const now = new Date('2026-12-11T12:00:00Z');
const hours = (h: number) => new Date(now.getTime() - h * 3_600_000);

beforeAll(async () => {
  await connectTestDb();
  ({ dir, cleanup } = await tempMediaDir());
  store = new LocalDiskMediaStore(dir, '/media/u');
});
afterAll(async () => {
  await cleanup();
  await closeTestDb();
});
beforeEach(() => Media.deleteMany({}));

async function mk(opts: {
  status: 'pending' | 'attached' | 'deleted';
  kind?: 'post' | 'story' | 'meal';
  createdAt?: Date;
  expiresAt?: Date | null;
}) {
  const img = await processImage(
    await makeJpeg({ w: 600, h: 800 }),
    opts.kind ?? 'post',
    store,
    now,
  );
  const row = await Media.create({
    ownerId: '64b000000000000000000001',
    kind: opts.kind ?? 'post',
    status: opts.status,
    clientId: randomUUID(),
    width: img.width,
    height: img.height,
    blurhash: img.blurhash,
    variants: img.variants,
    expiresAt: opts.expiresAt ?? null,
    createdAt: opts.createdAt ?? now,
  });
  const exists = async () =>
    Promise.all(
      Object.values(img.variants).map((v) =>
        access(path.join(dir, v.key)).then(
          () => true,
          () => false,
        ),
      ),
    );
  return { row, exists };
}

describe('runMediaSweep', () => {
  it('deletes stale pending uploads but keeps fresh ones', async () => {
    const stale = await mk({ status: 'pending', createdAt: hours(25) });
    const fresh = await mk({ status: 'pending', createdAt: hours(23) });
    const r = await runMediaSweep(now, { store });
    expect(r).toEqual({ orphans: 1, removed: 0, expiredStories: 0, expiredMeals: 0, held: 0 });
    expect(await Media.findById(stale.row._id)).toBeNull();
    expect(await stale.exists()).toEqual([false, false, false]);
    expect(await Media.findById(fresh.row._id)).not.toBeNull();
    expect(await fresh.exists()).toEqual([true, true, true]);
  });

  it('deletes media of removed posts and stories, and keeps attached media', async () => {
    const gone = await mk({ status: 'deleted' });
    const live = await mk({ status: 'attached' });
    const r = await runMediaSweep(now, { store });
    expect(r.removed).toBe(1);
    expect(await gone.exists()).toEqual([false, false, false]);
    expect(await live.exists()).toEqual([true, true, true]);
  });

  it('deletes expired story media, not live story media or post media', async () => {
    const expired = await mk({
      status: 'attached',
      kind: 'story',
      expiresAt: new Date(now.getTime() - 1),
    });
    const exactly = await mk({ status: 'attached', kind: 'story', expiresAt: now });
    const live = await mk({
      status: 'attached',
      kind: 'story',
      expiresAt: new Date(now.getTime() + 1),
    });
    const r = await runMediaSweep(now, { store });
    expect(r.expiredStories).toBe(2);
    expect(await expired.exists()).toEqual([false, false, false]);
    expect(await exactly.exists()).toEqual([false, false, false]);
    expect(await live.exists()).toEqual([true, true, true]);
  });

  it('deletes Diet meal photos at expiresAt (30 days), not before, and not pending ones early', async () => {
    const due = await mk({
      status: 'attached',
      kind: 'meal',
      expiresAt: new Date(now.getTime() - 1),
    });
    const later = await mk({
      status: 'attached',
      kind: 'meal',
      expiresAt: new Date(now.getTime() + 1),
    });
    const pending = await mk({ status: 'pending', kind: 'meal', createdAt: hours(2) });
    const r = await runMediaSweep(now, { store });
    expect(r.expiredMeals).toBe(1);
    expect(await due.exists()).toEqual([false, false, false]);
    expect(await later.exists()).toEqual([true, true, true]);
    expect(await pending.exists()).toEqual([true, true, true]);
    // An abandoned draft's photo is an orphan after 24 hours.
    const stale = await mk({ status: 'pending', kind: 'meal', createdAt: hours(25) });
    expect((await runMediaSweep(now, { store })).orphans).toBe(1);
    expect(await stale.exists()).toEqual([false, false, false]);
  });

  it('is idempotent: a second run does nothing', async () => {
    await mk({ status: 'pending', createdAt: hours(30) });
    await mk({ status: 'deleted' });
    await runMediaSweep(now, { store });
    expect(await runMediaSweep(now, { store })).toEqual({
      orphans: 0,
      removed: 0,
      expiredStories: 0,
      expiredMeals: 0,
      held: 0,
    });
  });

  it('keeps media under an evidence hold, even for an expired story, and counts it', async () => {
    const held = await mk({
      status: 'attached',
      kind: 'story',
      expiresAt: new Date(now.getTime() - 1),
    });
    await Media.updateOne({ _id: held.row._id }, { evidenceHold: true });
    const heldOrphan = await mk({ status: 'pending', createdAt: hours(30) });
    await Media.updateOne({ _id: heldOrphan.row._id }, { evidenceHold: true });
    const heldDeleted = await mk({ status: 'deleted' });
    await Media.updateOne({ _id: heldDeleted.row._id }, { evidenceHold: true });
    const r = await runMediaSweep(now, { store });
    expect(r).toEqual({ orphans: 0, removed: 0, expiredStories: 0, expiredMeals: 0, held: 3 });
    expect(await held.exists()).toEqual([true, true, true]);
    expect(await heldOrphan.exists()).toEqual([true, true, true]);
    expect(await heldDeleted.exists()).toEqual([true, true, true]);
    // The review frees them: the next sweep removes them.
    await Media.updateMany({}, { evidenceHold: false });
    expect(await runMediaSweep(now, { store })).toEqual({
      orphans: 1,
      removed: 1,
      expiredStories: 1,
      expiredMeals: 0,
      held: 0,
    });
    expect(await held.exists()).toEqual([false, false, false]);
  });

  it('keeps retained media until retainUntil, then removes it', async () => {
    const day = 86_400_000;
    const deleted = await mk({ status: 'deleted' });
    await Media.updateOne({ _id: deleted.row._id }, { retainUntil: new Date(now.getTime() + day) });
    const expired = await mk({
      status: 'attached',
      kind: 'story',
      expiresAt: new Date(now.getTime() - 1),
    });
    await Media.updateOne({ _id: expired.row._id }, { retainUntil: new Date(now.getTime() + day) });
    expect(await runMediaSweep(now, { store })).toEqual({
      orphans: 0,
      removed: 0,
      expiredStories: 0,
      expiredMeals: 0,
      held: 2,
    });
    expect(await deleted.exists()).toEqual([true, true, true]);
    const later = new Date(now.getTime() + day);
    expect(await runMediaSweep(later, { store })).toEqual({
      orphans: 0,
      removed: 1,
      expiredStories: 1,
      expiredMeals: 0,
      held: 0,
    });
    expect(await deleted.exists()).toEqual([false, false, false]);
    expect(await expired.exists()).toEqual([false, false, false]);
  });

  it('still removes stale orphans that no report holds', async () => {
    const orphan = await mk({ status: 'pending', createdAt: hours(30) });
    expect((await runMediaSweep(now, { store })).orphans).toBe(1);
    expect(await orphan.exists()).toEqual([false, false, false]);
  });
});
