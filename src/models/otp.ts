import { Schema, model } from 'mongoose';

export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;

const otpSchema = new Schema({
  phone: { type: String, required: true, unique: true },
  // SHA-256 of the 6-digit code; the code itself is never stored.
  codeHash: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now, expires: OTP_TTL_SECONDS },
});

export const Otp = model('Otp', otpSchema);
