import type { Env } from '../../config/env';
import { disabledMessageChannel, type MessageChannel } from './channel';

/** v1: always the disabled channel. A provider adapter would be chosen here from the environment. */
export function createMessageChannel(_env?: Partial<Env>): MessageChannel {
  return disabledMessageChannel;
}
