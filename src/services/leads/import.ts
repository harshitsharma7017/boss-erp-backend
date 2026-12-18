import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  INQUIRY_IMPORT_MAX_ROWS,
  type ImportResult,
  type InquiryImportRowError,
} from '../../contract';
import { CsvError, decodeCsv, parseCsv } from '../../domain/leads/csv';
import { campaignKeyOf } from '../../domain/leads/campaign';
import { mapMetaRows, type LeadRow } from '../../domain/leads/meta';
import { statusFields } from '../../domain/inquiries/rules';
import { todayIst } from '../../domain/roster-rules';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Inquiry } from '../../models/inquiry';
import { User } from '../../models/user';
import { bumpLeadStat, statKeyOf } from './lead-stats';
import { suppressedOf, suppressionDigests } from './suppression';

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);
const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

/** A CSV problem as the HTTP error the staff member sees. Never carries file text. */
function csvHttpError(e: CsvError): HttpError {
  if (e.code === 'not_csv') {
    return new HttpError(415, 'That file is not a CSV export', 'not_csv');
  }
  if (e.code === 'csv_too_large') {
    return new HttpError(400, 'The file has too many leads', 'csv_too_large', {
      limit: 'rows',
      max: INQUIRY_IMPORT_MAX_ROWS,
    });
  }
  return new HttpError(400, 'The file could not be read as a CSV', 'csv_malformed');
}

/**
 * Imports a Meta Lead Ads CSV export (v1: staff upload; there is no Meta API access and nothing here
 * is a sync). `dryRun` reads and checks the file and writes nothing. The file is untrusted and lives
 * only in memory: nothing from it is evaluated, logged or echoed back (the result has counts, row
 * numbers and reasons only).
 *
 * A lead is skipped as a duplicate when its Meta lead id is already an inquiry (any status), when an
 * open inquiry has its mobile (the one-open-inquiry-per-mobile rule), or when a member has its mobile.
 * A lead is also skipped (`duplicates.suppressed`, counted only when no reason above applies) when its
 * mobile or lead id is on the suppression list: the owner deleted that inquiry (an erasure), or it was
 * a Meta lead marked lost (its lead id only), so an old export never brings back an erased or purged
 * person and the lead counters never count them twice. The result never says which rows these were.
 * So uploading the same file again creates nothing. Each new lead is its own transaction (inquiry plus
 * lead counter), so one bad row never rolls back the others and is reported by its row number.
 * New leads are `meta_ads` inquiries, due today, created at Meta's `created_time` when it is given
 * (never in the future), so cost per lead lands in the right month.
 */
export async function importMetaLeads(
  actor: { id: string },
  file: Uint8Array,
  dryRun: boolean,
  now: Date,
  suppressionKey: Buffer,
): Promise<ImportResult> {
  let mapped;
  try {
    mapped = mapMetaRows(parseCsv(decodeCsv(file), INQUIRY_IMPORT_MAX_ROWS));
  } catch (e) {
    if (e instanceof CsvError) throw csvHttpError(e);
    throw e;
  }
  const result: ImportResult = {
    dryRun,
    total: mapped.total,
    created: 0,
    duplicates: { externalLeadId: 0, openInquiry: 0, member: 0, suppressed: 0 },
    invalid: [...mapped.invalid],
    missingColumns: mapped.missingColumns,
  };
  if (mapped.missingColumns.length) {
    if (dryRun) return result;
    throw new HttpError(400, 'The file lacks a required column', 'missing_columns', {
      missingColumns: mapped.missingColumns,
    });
  }

  const ids = mapped.leads.flatMap((l) => (l.externalLeadId ? [l.externalLeadId] : []));
  const phones = mapped.leads.map((l) => l.phone);
  const digestsOf = (l: LeadRow) => suppressionDigests(suppressionKey, l);
  const [knownIds, openPhones, memberPhones, suppressed] = await Promise.all([
    Inquiry.find({ externalLeadId: { $in: ids } }, { externalLeadId: 1 }).lean(),
    Inquiry.find({ open: true, phone: { $in: phones } }, { phone: 1 }).lean(),
    User.find({ role: 'member', phone: { $in: phones } }, { phone: 1 }).lean(),
    suppressedOf(mapped.leads.flatMap(digestsOf)),
  ]);
  const haveId = new Set(knownIds.map((r) => r.externalLeadId));
  const haveOpen = new Set(openPhones.map((r) => r.phone));
  const haveMember = new Set(memberPhones.map((r) => r.phone));

  const fresh: LeadRow[] = [];
  for (const lead of mapped.leads) {
    if (lead.externalLeadId && haveId.has(lead.externalLeadId)) result.duplicates.externalLeadId++;
    else if (haveOpen.has(lead.phone)) result.duplicates.openInquiry++;
    else if (haveMember.has(lead.phone)) result.duplicates.member++;
    else if (digestsOf(lead).some((d) => suppressed.has(d))) result.duplicates.suppressed++;
    else fresh.push(lead);
  }
  if (dryRun) {
    result.created = fresh.length;
    return result;
  }

  const today = dayDate(todayIst(now));
  for (const lead of fresh) {
    // Meta's own time, unless it is missing or in the future.
    const createdAt = lead.createdTime && lead.createdTime <= now ? lead.createdTime : now;
    const campaign = lead.campaign;
    try {
      await withTx(async (s) => {
        await Inquiry.create(
          [
            {
              _id: new mongoose.Types.ObjectId(),
              name: lead.name,
              phone: lead.phone,
              email: lead.email,
              source: 'meta_ads',
              campaign,
              campaignKey: campaign ? campaignKeyOf(campaign) : null,
              externalLeadId: lead.externalLeadId,
              notes: '',
              ...statusFields('new'),
              followUpOn: today,
              createdBy: actor.id,
              updatedBy: actor.id,
              clientId: `import-${randomUUID()}`,
              createdAt,
            },
          ],
          { session: s },
        );
        await bumpLeadStat(
          statKeyOf({ createdAt, source: 'meta_ads', campaign }),
          { created: 1 },
          s,
        );
      });
      result.created++;
    } catch (e) {
      // Deliberately nothing is logged: the error text can hold the row (a duplicate-key message
      // names the phone). A race with another upload shows as a duplicate, anything else as failed.
      if (isDuplicate(e)) {
        if (
          lead.externalLeadId &&
          (await Inquiry.exists({ externalLeadId: lead.externalLeadId }))
        ) {
          result.duplicates.externalLeadId++;
          continue;
        }
        if (await Inquiry.exists({ open: true, phone: lead.phone })) {
          result.duplicates.openInquiry++;
          continue;
        }
      }
      result.invalid.push({ row: lead.row, reason: 'save_failed' as InquiryImportRowError });
    }
  }
  result.invalid.sort((a, b) => a.row - b.row);
  if (result.created > 0) {
    await audit({
      actorId: actor.id,
      action: 'inquiry.import',
      entity: 'inquiry_import',
      entityId: new mongoose.Types.ObjectId(),
      after: { count: result.created },
    });
  }
  return result;
}
