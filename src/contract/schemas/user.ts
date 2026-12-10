import { z } from 'zod';
import { ROLES } from '../roles';

/** The only user shape allowed in buddy, feed and /me responses. No phone, no last name. */
export const publicUserSchema = z.object({
  id: z.string(),
  firstName: z.string(),
  role: z.enum(ROLES),
});
export type PublicUser = z.infer<typeof publicUserSchema>;
