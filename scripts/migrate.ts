// Applies the idempotent schema (same SQL the server runs on boot). Usage: npm run db:migrate
import '../server/env';
import { applySchema, closeDb } from '../server/db';

async function main(): Promise<void> {
  await applySchema();
  console.log('[migrate] schema applied (idempotent).');
}

main()
  .catch((err) => {
    console.error('[migrate] failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
