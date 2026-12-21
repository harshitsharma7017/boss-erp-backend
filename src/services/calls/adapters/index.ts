import type { Env } from '../../../config/env';
import { genericCallAdapter } from './generic';
import type { CallProviderAdapter } from './types';

const ADAPTERS: Record<string, CallProviderAdapter> = { generic: genericCallAdapter };

/** The adapter for the configured provider; null unless the provider and its secret are both set. */
export function adapterFor(env: Pick<Env, 'calls'>): CallProviderAdapter | null {
  if (!env.calls.configured || !env.calls.provider) return null;
  return ADAPTERS[env.calls.provider] ?? null;
}
