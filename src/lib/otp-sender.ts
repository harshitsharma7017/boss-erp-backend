import type { Logger } from 'pino';

export interface OtpSender {
  send(phone: string, code: string): Promise<void>;
}

/** Placeholder until the owner picks an SMS/WhatsApp provider (open question 18). */
export class ConsoleOtpSender implements OtpSender {
  constructor(private readonly logger: Logger) {}

  async send(phone: string, code: string): Promise<void> {
    this.logger.info(`[OTP placeholder] code ${code} for ***${phone.slice(-4)}`);
  }
}
