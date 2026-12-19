import { Types } from 'mongoose';
import type { InquiryOrigin } from '../../contract';

/**
 * Fixed user ids that stand for the website form and the AI receptionist as the creator of a lead.
 * They are not real users: no account has them, so nothing can sign in as them. The inquiry detail
 * shows them by name; the `origin` field is what the app should read.
 */
export const SYSTEM_ACTORS = {
  website: new Types.ObjectId('000000000000000000000a01'),
  ai_call: new Types.ObjectId('000000000000000000000a02'),
} as const;

export const SYSTEM_ACTOR_NAMES: Record<keyof typeof SYSTEM_ACTORS, string> = {
  website: 'Website',
  ai_call: 'AI receptionist',
};

export function systemActorView(id: string) {
  for (const key of Object.keys(SYSTEM_ACTORS) as (keyof typeof SYSTEM_ACTORS)[]) {
    if (String(SYSTEM_ACTORS[key]) === id) {
      // The role is a placeholder to fit the person shape; read `origin` instead.
      return { id, firstName: SYSTEM_ACTOR_NAMES[key], role: 'admin' as const };
    }
  }
  return null;
}

export const isSystemOrigin = (o: InquiryOrigin): o is 'website' | 'ai_call' => o !== 'staff';
