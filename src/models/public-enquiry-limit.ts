import { Schema, model } from 'mongoose';

/**
 * How many website enquiries one mobile has sent on one IST day. The id is a keyed digest plus the
 * date (`mobileLimitId`), so no mobile is stored; rows expire after two days.
 */
const publicEnquiryLimitSchema = new Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'public_enquiry_limits', versionKey: false },
);
publicEnquiryLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PublicEnquiryLimit = model('PublicEnquiryLimit', publicEnquiryLimitSchema);
