import type { Env } from '../../config/env';
import { LocalDiskMediaStore } from './local-store';
import type { MediaStore } from './store';

/** The one place a store is built, for the API and the workers. Only `local` exists; anything else is an error. */
export function createMediaStore(
  env: Pick<Env, 'MEDIA_STORE' | 'MEDIA_DIR' | 'mediaPublicBase'>,
): MediaStore {
  if (env.MEDIA_STORE !== 'local') {
    throw new Error(`Unsupported MEDIA_STORE: ${String(env.MEDIA_STORE)}`);
  }
  return new LocalDiskMediaStore(env.MEDIA_DIR, env.mediaPublicBase);
}
