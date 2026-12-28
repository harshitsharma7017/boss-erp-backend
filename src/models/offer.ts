import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { NAME_MAX_CATALOG, OFFER_KINDS } from '../contract';
import { requiredDate } from './finance-fields';
import { gymScoped } from './plugins/gym-scoped';

/** A discount chosen at sale (never automatic). Percent is 1..100; flat is paise. */
const offerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX_CATALOG },
    kind: { type: String, enum: OFFER_KINDS, required: true },
    value: { type: Number, required: true, min: 1 },
    validFrom: requiredDate,
    validTo: requiredDate,
    /** Empty means every plan. */
    planIds: { type: [Schema.Types.ObjectId], default: [] },
    active: { type: Boolean, default: true, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
  },
  { collection: 'offers', versionKey: false, timestamps: true },
);
offerSchema.index({ active: 1, validFrom: 1, validTo: 1 });
offerSchema.index({ createdBy: 1, clientId: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
offerSchema.plugin(gymScoped);

export const Offer = model('Offer', offerSchema);
export type OfferRow = InferSchemaType<typeof offerSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
