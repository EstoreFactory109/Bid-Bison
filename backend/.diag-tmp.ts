import 'dotenv/config';
import { schemaIndexBackfillService } from './src/services/user-db-migration.service.js';
// Retry past the transient DNS failures this machine keeps hitting; the pass is
// idempotent so an already-done tenant costs only its column/index check.
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    await schemaIndexBackfillService.ensureForAllTenants();
    console.log(`pass ${attempt} finished cleanly`);
  } catch (err) {
    console.log(`pass ${attempt} aborted: ${err instanceof Error ? err.message : err}`);
  }
}
process.exit(0);
