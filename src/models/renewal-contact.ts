import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { CONTACT_CHANNELS } from '../contract';

/**
 * A manual contact: staff tapped the WhatsApp, SMS or call link for a member with a renewal due.
 * It records that the link was used, not that a message was delivered, and holds no phone number
 * or message text.
 */
const renewalContactSchema = new Schema(
  {
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: CONTACT_CHANNELS, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
  },
  { collection: 'renewal_contacts', versionKey: false },
);
renewalContactSchema.index({ membershipId: 1, at: -1 });

export const RenewalContact = model('RenewalContact', renewalContactSchema);
export type RenewalContactRow = InferSchemaType<typeof renewalContactSchema> & {
  _id: Types.ObjectId;
};
