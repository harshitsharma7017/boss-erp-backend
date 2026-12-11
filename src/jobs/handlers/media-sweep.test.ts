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
  kind?: 'post' | 'story';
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
    expect(r).toEqual({ orphans: 1, removed: 0, expiredStories: 0 });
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

  it('is idempotent: a second run does nothing', async () => {
    await mk({ status: 'pending', createdAt: hours(30) });
    await mk({ status: 'deleted' });
    await runMediaSweep(now, { store });
    expect(await runMediaSweep(now, { store })).toEqual({
      orphans: 0,
      removed: 0,
      expiredStories: 0,
    });
  });
});
