import { loadEnv } from '../src/config/env';
import { syncTemplates } from '../src/services/whatsapp/template-admin';

// Creates the missing WhatsApp templates and prints each one's status; `-- --check` only reads.
const wa = loadEnv().whatsapp;
if (!wa?.businessAccountId) {
  console.error(
    'Set the WHATSAPP_* variables, including WHATSAPP_BUSINESS_ACCOUNT_ID (see .env.example).',
  );
  process.exit(1);
}
const ok = await syncTemplates(
  { accessToken: wa.accessToken, businessAccountId: wa.businessAccountId },
  { check: process.argv.includes('--check'), log: (line) => console.log(line) },
);
process.exit(ok ? 0 : 1);
