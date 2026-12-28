import { Schema, Types, model, type ClientSession, type InferSchemaType } from 'mongoose';
import { MONEY_MAX_PAISE, NOTE_MAX, PAYMENT_METHODS, REFERENCE_MAX } from '../contract';
import { requiredDate } from './finance-fields';
import { Membership } from './membership';
import { gymScoped } from './plugins/gym-scoped';

/** A recorded payment (no gateway). Never deleted: voided with a reason, and the receipt keeps its number. */
const paymentSchema = new Schema(
  {
    membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amountPaise: { type: Number, required: true, min: 1, max: MONEY_MAX_PAISE },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    // A transaction id or the last 4 digits. Never a UPI handle or a phone number.
    reference: { type: String, default: null, maxlength: REFERENCE_MAX },
    receivedOn: requiredDate,
    receiptNo: { type: String, required: true },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidReason: { type: String, default: null, maxlength: NOTE_MAX },
  },
  { collection: 'payments', versionKey: false, timestamps: true },
);
paymentSchema.index({ receiptNo: 1 }, { unique: true });
paymentSchema.index({ recordedBy: 1, clientId: 1 }, { unique: true }); // idempotent create
paymentSchema.index({ receivedOn: 1 });
paymentSchema.index({ memberId: 1, receivedOn: -1 });
paymentSchema.index({ membershipId: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
paymentSchema.plugin(gymScoped);

export const Payment = model('Payment', paymentSchema);
export type PaymentRow = InferSchemaType<typeof paymentSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

/** The sum of a membership's live (not voided) payments. */
export async function livePaidPaise(
  membershipId: Types.ObjectId | string,
  session?: ClientSession,
): Promise<number> {
  const [row] = await Payment.aggregate<{ total: number }>([
    {
      $match: {
        membershipId: new Types.ObjectId(String(membershipId)),
        voidedAt: null,
      },
    },
    { $group: { _id: null, total: { $sum: '$amountPaise' } } },
  ]).session(session ?? null);
  return row?.total ?? 0;
}

/** Rewrites the membership's `paidPaise` cache from its live payments. Call inside the same transaction. */
export async function syncPaidPaise(
  membershipId: Types.ObjectId | string,
  session?: ClientSession,
): Promise<number> {
  const paid = await livePaidPaise(membershipId, session);
  await Membership.updateOne(
    { _id: membershipId },
    { $set: { paidPaise: paid } },
    session ? { session } : {},
  );
  return paid;
}
