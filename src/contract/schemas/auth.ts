import { z } from 'zod';

/** Indian mobile number in E.164: +91 followed by 10 digits starting 6-9. */
export const phoneSchema = z
  .string()
  .regex(/^\+91[6-9]\d{9}$/, 'Enter a valid Indian mobile number');

export const otpCodeSchema = z.string().regex(/^\d{6}$/, 'Code must be 6 digits');

export const otpRequestSchema = z.object({ phone: phoneSchema });
export type OtpRequest = z.infer<typeof otpRequestSchema>;

export const otpVerifySchema = z.object({ phone: phoneSchema, code: otpCodeSchema });
export type OtpVerify = z.infer<typeof otpVerifySchema>;
