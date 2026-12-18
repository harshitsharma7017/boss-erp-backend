import {
  INQUIRY_CAMPAIGN_MAX,
  INQUIRY_NAME_MAX,
  emailSchema,
  type InquiryImportColumn,
  type InquiryImportRowError,
} from '../../contract';
import { normaliseIndianMobile } from './phone';

export { normaliseIndianMobile };

/**
 * A header as a plain key: lower case, accents folded, every run of other characters one `_`.
 * "Full Name", "full_name" and "FULL-NAME" are all `full_name`.
 */
export const normaliseHeader = (h: string): string =>
  h
    .normalize('NFKC')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/**
 * Known Meta Lead Ads export headers by meaning, in order of preference (a file with two of them
 * uses the first that has a value). A new Meta spelling is a one-line change here plus a fixture.
 */
export const HEADER_ALIASES = {
  name: ['full_name', 'name', 'fullname', 'lead_name', 'customer_name', 'your_name'],
  firstName: ['first_name', 'firstname'],
  lastName: ['last_name', 'lastname', 'surname'],
  phone: [
    'phone_number',
    'phone',
    'mobile_number',
    'mobile',
    'phonenumber',
    'contact_number',
    'whatsapp_number',
    'mobile_phone',
  ],
  email: ['email', 'email_address', 'e_mail'],
  campaign: ['campaign_name', 'campaign'],
  id: ['id', 'lead_id', 'leadgen_id', 'leadid'],
  createdTime: ['created_time', 'created_at', 'created_on', 'date_created', 'created'],
} as const;
type Field = keyof typeof HEADER_ALIASES;

/** A lead row ready to save. `row` is the spreadsheet row number (the header is row 1). */
export interface LeadRow {
  row: number;
  name: string;
  /** +91XXXXXXXXXX. */
  phone: string;
  email: string | null;
  campaign: string | null;
  externalLeadId: string | null;
  /** When Meta says the lead came in; null when absent or unreadable. */
  createdTime: Date | null;
}

export interface MappedLeads {
  /** Non-blank lead rows read (everything below the header). */
  total: number;
  leads: LeadRow[];
  invalid: { row: number; reason: InquiryImportRowError }[];
  missingColumns: InquiryImportColumn[];
}

/**
 * Text that becomes part of a stored name or campaign: control characters out, and any leading
 * `=`, `+`, `-`, `@` (a spreadsheet formula, even a quoted one) stripped, so a value that is later
 * opened or exported in Excel cannot run. Nothing is ever evaluated here.
 */
export function neutralise(raw: string): string {
  const clean = raw
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.replace(/^[=+\-@\s]+/, '');
}

/** Meta's `l:123…` ids and bare numbers are the same lead. Anything odd is no id (never a dedupe key). */
export function cleanLeadId(raw: string): string | null {
  const id = raw.trim().replace(/^l:/i, '');
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(id) ? id : null;
}

/**
 * Meta's `created_time`: ISO 8601 with or without an offset (`+0530`, `+05:30`, `Z`), or
 * `YYYY-MM-DD HH:mm:ss`. No offset means IST. Anything else is null.
 */
export function parseCreatedTime(raw: string): Date | null {
  const s = raw.trim();
  const m =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (!m) return null;
  let zone = m[4] ?? '+05:30';
  if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? ':00'}${zone.toUpperCase()}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Maps a parsed Meta Lead Ads CSV (header row first) to lead rows. Reports `missingColumns` (name
 * and phone are required), and per row why it is not usable: no name, a phone that is not an Indian
 * mobile, an email that is not an email, or the same lead id or mobile twice in the file (the first
 * one wins). Reasons carry no cell text.
 */
export function mapMetaRows(rows: string[][]): MappedLeads {
  const header = (rows[0] ?? []).map(normaliseHeader);
  const columns = (field: Field): number[] =>
    HEADER_ALIASES[field].flatMap((alias) => {
      const at = header.indexOf(alias);
      return at < 0 ? [] : [at];
    });
  const col = Object.fromEntries(
    (Object.keys(HEADER_ALIASES) as Field[]).map((f) => [f, columns(f)]),
  ) as Record<Field, number[]>;

  const missingColumns: InquiryImportColumn[] = [];
  if (!col.name.length && !col.firstName.length) missingColumns.push('name');
  if (!col.phone.length) missingColumns.push('phone');
  const body = rows.slice(1);
  if (missingColumns.length) return { total: body.length, leads: [], invalid: [], missingColumns };

  const cellOf = (cells: string[], idx: number[]) => {
    for (const i of idx) {
      const v = (cells[i] ?? '').trim();
      if (v) return v;
    }
    return '';
  };

  const leads: LeadRow[] = [];
  const invalid: MappedLeads['invalid'] = [];
  const seenIds = new Set<string>();
  const seenPhones = new Set<string>();
  body.forEach((cells, i) => {
    const row = i + 2;
    const reject = (reason: InquiryImportRowError) => invalid.push({ row, reason });

    const fullName = cellOf(cells, col.name);
    const rawName =
      fullName || [cellOf(cells, col.firstName), cellOf(cells, col.lastName)].join(' ');
    const name = neutralise(rawName).slice(0, INQUIRY_NAME_MAX).trim();
    if (!name) return reject('no_name');

    const phone = normaliseIndianMobile(cellOf(cells, col.phone));
    if (!phone) return reject('bad_phone');

    const rawEmail = cellOf(cells, col.email);
    let email: string | null = null;
    if (rawEmail) {
      const parsed = emailSchema.safeParse(rawEmail);
      if (!parsed.success) return reject('bad_email');
      email = parsed.data;
    }

    const rawId = cellOf(cells, col.id);
    const externalLeadId = rawId ? cleanLeadId(rawId) : null;
    if ((externalLeadId && seenIds.has(externalLeadId)) || seenPhones.has(phone)) {
      return reject('duplicate_in_file');
    }
    if (externalLeadId) seenIds.add(externalLeadId);
    seenPhones.add(phone);

    const campaign = neutralise(cellOf(cells, col.campaign)).slice(0, INQUIRY_CAMPAIGN_MAX).trim();
    const created = cellOf(cells, col.createdTime);
    leads.push({
      row,
      name,
      phone,
      email,
      campaign: campaign || null,
      externalLeadId,
      createdTime: created ? parseCreatedTime(created) : null,
    });
  });
  return { total: body.length, leads, invalid, missingColumns };
}
