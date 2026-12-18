/**
 * Where leads come from. v1 builds `csv_upload` only: staff upload the Meta Lead Ads export (see
 * `services/leads/import.ts`). `meta_webhook` (Graph API leadgen webhooks, needing a Meta app with
 * `leads_retrieval`, business verification and a long-lived page token) is an interface with no
 * implementation, and so is the Marketing API spend sync. Imported data is never presented as synced.
 */
export interface LeadSource {
  name: 'csv_upload' | 'meta_webhook';
}

export const IMPLEMENTED_LEAD_SOURCES: readonly LeadSource['name'][] = ['csv_upload'];
