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

/** Push delivery. WhatsApp has its own job and state (`./whatsapp.ts`); SMS is not built. */
export interface NotificationChannel {
  name: 'push';
  enabled(): boolean;
  send(n: NotificationLike): Promise<SendResult>;
}
