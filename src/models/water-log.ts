import { Schema, model } from 'mongoose';
import { WATER_DAY_MAX_ML } from '../contract';
import { WATER_LOG_RETENTION_DAYS } from '../domain/water/rules';

/** A member's water total for one IST day. The member's own data: not shown to staff, not audited. */
const waterLogSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** IST calendar day, YYYY-MM-DD. */
    date: { type: String, required: true },
    ml: { type: Number, required: true, min: 0, max: WATER_DAY_MAX_ML },
    createdAt: { type: Date, default: Date.now, required: true },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'water_logs', versionKey: false },
);
waterLogSchema.index({ memberId: 1, date: 1 }, { unique: true });
waterLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: WATER_LOG_RETENTION_DAYS * 86_400 });

export const WaterLog = model('WaterLog', waterLogSchema);
