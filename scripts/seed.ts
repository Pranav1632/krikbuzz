// Applies schema and seeds: demo match + admin/fan accounts from env (idempotent).
// Usage: npm run db:seed
import '../server/env';
import { applySchema, closeDb } from '../server/db';
import { DEMO_MATCH_ID, seedDatabase } from '../server/services/seed';

async function main(): Promise<void> {
  await applySchema();
  await seedDatabase();
  console.log(`[seed] ready. Demo match id: "${DEMO_MATCH_ID}"`);
  if (process.env.ADMIN_EMAIL) console.log(`[seed] admin account: ${process.env.ADMIN_EMAIL}`);
  if (process.env.SEED_FAN_EMAIL) console.log(`[seed] fan account:   ${process.env.SEED_FAN_EMAIL}`);
}

main()
  .catch((err) => {
    console.error('[seed] failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
