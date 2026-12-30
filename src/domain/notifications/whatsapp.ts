import {
  renewalReminderPayloadSchema,
  requestDecisionPayloadSchema,
  shiftChangedPayloadSchema,
} from '../../contract/schemas/notifications';

/** The notification types that also go out on WhatsApp (docs/whatsapp-plan.md). */
export const WHATSAPP_TYPES = [
  'shift_changed',
  'request_approved',
  'request_declined',
  'renewal_reminder',
] as const;

export const isWhatsAppType = (type: string): boolean =>
  (WHATSAPP_TYPES as readonly string[]).includes(type);

export type TemplateName =
  | 'boss_shift_changed'
  | 'boss_request_decided'
  | 'boss_membership_ending'
  | 'boss_membership_ended';

/** UTILITY templates, language `en`. After changing a body, get it approved by Meta again. */
export const WHATSAPP_TEMPLATES: Record<
  TemplateName,
  { name: TemplateName; body: string; example: string[] }
> = {
  boss_shift_changed: {
    name: 'boss_shift_changed',
    body: 'Your BOSS Fitness roster has been updated. Date: {{1}}. Shift: {{2}}. Open the BOSS Fitness app to see your full roster.',
    example: ['Tue 5 Jan 2027', '06:00 to 12:00'],
  },
  boss_request_decided: {
    name: 'boss_request_decided',
    body: 'Your {{1}} request for {{2}} at BOSS Fitness was {{3}}. Open the BOSS Fitness app to see the details.',
    example: ['day-off', 'Tue 5 Jan 2027', 'approved'],
  },
  boss_membership_ending: {
    name: 'boss_membership_ending',
    body: 'This is an update about your BOSS Fitness membership. Your {{1}} plan ends on {{2}}. The front desk can answer any questions about it.',
    example: ['Gym 3 months', 'Sun 20 Dec 2026'],
  },
  boss_membership_ended: {
    name: 'boss_membership_ended',
    body: 'This is an update about your BOSS Fitness membership. Your {{1}} plan ended on {{2}}. The front desk can answer any questions about it.',
    example: ['Gym 3 months', 'Sun 20 Dec 2026'],
  },
};

/** A template parameter must be one non-empty line; Meta rejects newlines, tabs and long spaces. */
export function cleanParam(s: string, max = 60): string {
  const line = s.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  // By code point, so the cap never splits a surrogate pair.
  return Array.from(line).slice(0, max).join('').trim() || '-';
}

const dateLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00Z`));

/** `MORNING` -> `Morning`. */
const codeLabel = (code: string) =>
  code.charAt(0) + code.slice(1).toLowerCase().replaceAll('_', ' ');

/** The template and its parameters for a notification; throws on another type or a bad payload. */
export function buildWhatsAppTemplate(
  type: string,
  payload: unknown,
): { name: TemplateName; params: string[] } {
  const build = (name: TemplateName, ...params: string[]) => ({
    name,
    params: params.map((p) => cleanParam(p)),
  });
  if (type === 'shift_changed') {
    const p = shiftChangedPayloadSchema.parse(payload);
    const shift =
      p.shiftCode === null
        ? 'No shift assigned'
        : p.shiftCode === 'OFF'
          ? 'Day off'
          : p.segments.map((s) => `${s.start} to ${s.end}`).join(' and ') || codeLabel(p.shiftCode);
    const date =
      p.cause === 'shift_type' && p.shiftCode !== null
        ? `${codeLabel(p.shiftCode)} days from ${dateLabel(p.date)}`
        : dateLabel(p.date);
    return build('boss_shift_changed', date, shift);
  }
  if (type === 'request_approved' || type === 'request_declined') {
    // The decision note is free text written by staff: never sent.
    const p = requestDecisionPayloadSchema.parse(payload);
    return build(
      'boss_request_decided',
      p.requestType === 'day_off' ? 'day-off' : 'swap',
      dateLabel(p.date),
      type === 'request_approved' ? 'approved' : 'declined',
    );
  }
  if (type === 'renewal_reminder') {
    const p = renewalReminderPayloadSchema.parse(payload);
    return build(
      p.stage === 'overdue' ? 'boss_membership_ended' : 'boss_membership_ending',
      p.planName,
      dateLabel(p.endDate),
    );
  }
  throw new Error(`No WhatsApp template for ${type}`);
}
