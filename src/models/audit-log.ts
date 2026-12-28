import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

const auditLogSchema = new Schema(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, required: true },
    entity: { type: String, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    at: { type: Date, default: Date.now, required: true },
  },
  { collection: 'auditLog', versionKey: false },
);
auditLogSchema.index({ entity: 1, entityId: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
auditLogSchema.plugin(gymScoped, { optional: true });

export const AuditLog = model('AuditLog', auditLogSchema);
