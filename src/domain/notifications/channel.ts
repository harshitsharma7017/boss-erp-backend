export interface NotificationLike {
  id: string;
  userId: string;
  type: string;
  payload: unknown;
}

export interface SendResult {
  status: 'sent' | 'skipped' | 'failed';
  retryable?: boolean;
  error?: string;
}

/** A way to reach a user outside the app. Only `push` exists; WhatsApp and SMS are not built. */
export interface NotificationChannel {
  name: 'push' | 'whatsapp' | 'sms';
  enabled(): boolean;
  send(n: NotificationLike): Promise<SendResult>;
}
