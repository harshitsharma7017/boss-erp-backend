import { loadEnv } from '../src/config/env';
import { runMediaSweep } from '../src/jobs/handlers/media-sweep';
import { connectDb, disconnectDb } from '../src/lib/db';
import { forEachGym, mergeCounts } from '../src/lib/gyms';
import { LocalDiskMediaStore } from '../src/services/media/local-store';

const env = loadEnv();
await connectDb(env.MONGODB_URI);
const store = new LocalDiskMediaStore(env.MEDIA_DIR, env.mediaPublicBase);
const r = mergeCounts(await forEachGym(undefined, () => runMediaSweep(new Date(), { store })), {
  orphans: 0,
  removed: 0,
  expiredStories: 0,
  expiredMeals: 0,
  held: 0,
});
console.log(
  `Media sweep: ${r.orphans} orphan(s), ${r.removed} removed, ${r.expiredStories} expired story file set(s), ${r.expiredMeals} expired meal photo(s).`,
);
await disconnectDb();
