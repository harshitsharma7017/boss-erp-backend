import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import {
  MEMBERSHIP_KINDS,
  MEMBERSHIP_SOURCES,
  MONEY_MAX_PAISE,
  NOTE_MAX,
  OFFER_KINDS,
} from '../contract';
import { requiredDate } from './finance-fields';
import { gymScoped } from './plugins/gym-scoped';

const paise = { type: Number, required: true, min: 0, max: MONEY_MAX_PAISE, default: 0 } as const;

/**
 * A sold membership. The plan, offer and batch are snapshots, so a later fee or batch edit never
 * changes it. `paidPaise` is a cache of the live payments, rewritten inside the payment and void
 * transactions. The state (upcoming, active, expired) is derived from the dates, never stored.
 * Voids are written by the finance services; there are no Mongoose hooks.
 */
const membershipSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: MEMBERSHIP_KINDS, required: true },
    source: { type: String, enum: MEMBERSHIP_SOURCES, default: 'sale', required: true },
    previousMembershipId: { type: Schema.Types.ObjectId, ref: 'Membership', default: null },
    plan: {
      type: new Schema(
        {
          planId: { type: Schema.Types.ObjectId, required: true },
          name: { type: String, required: true },
          modeId: { type: Schema.Types.ObjectId, required: true },
          modeName: { type: String, required: true },
          durationMonths: { type: Number, required: true },
          feePaise: paise,
        },
        { _id: false },
      ),
      required: true,
    },
    offer: {
      type: new Schema(
        {
          offerId: { type: Schema.Types.ObjectId, required: true },
          name: { type: String, required: true },
          kind: { type: String, enum: OFFER_KINDS, required: true },
          value: { type: Number, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    discountPaise: paise,
    pricePaise: paise,
    /** Paid before the app existed (migrated memberships only). */
    priorPaidPaise: paise,
    paidPaise: paise,
    soldOn: requiredDate,
    startDate: requiredDate,
    endDate: requiredDate,
    batchId: { type: Schema.Types.ObjectId, ref: 'Batch', default: null },
    batchLabel: { type: String, default: null },
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, default: '', maxlength: NOTE_MAX },
    soldBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidReason: { type: String, default: null, maxlength: NOTE_MAX },
  },
  { collection: 'memberships', versionKey: false, timestamps: true },
);
membershipSchema.index({ soldBy: 1, clientId: 1 }, { unique: true }); // idempotent create
// One live renewal per membership: the renewal chain is a list.
membershipSchema.index(
  { previousMembershipId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      voidedAt: { $type: 'null' },
      previousMembershipId: { $type: 'objectId' },
    },
  },
);
membershipSchema.index({ memberId: 1, endDate: -1 });
membershipSchema.index({ endDate: 1 });
membershipSchema.index({ soldOn: 1 });
membershipSchema.index({ trainerId: 1, endDate: 1 });
membershipSchema.index({ 'offer.offerId': 1, soldOn: 1 });
membershipSchema.index({ batchId: 1, endDate: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
membershipSchema.plugin(gymScoped);

export const Membership = model('Membership', membershipSchema);
export type MembershipRow = InferSchemaType<typeof membershipSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
