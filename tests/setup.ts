import { afterAll } from 'vitest';

// Force deterministic, isolated test configuration regardless of the shell/.env.
(process.env as Record<string, string | undefined>).NODE_ENV = 'test';
process.env.TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz_test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.REDIS_URL = '';
process.env.BUS_MODE = 'local';
process.env.LLM_MODE = 'mock';
process.env.PLAN2API_KEY = '';
process.env.RAPIDROUTER_API_KEY = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.JWT_SECRET = 'test-only-jwt-secret-0123456789abcdef0123456789abcdef';
process.env.ADMIN_EMAIL = 'admin@krikbuzz.test';
process.env.ADMIN_PASSWORD = 'Admin@12345';
process.env.ADMIN_NAME = 'Match Admin';
process.env.SEED_FAN_EMAIL = 'fan@krikbuzz.test';
process.env.SEED_FAN_PASSWORD = 'Fan@12345';
process.env.SEED_FAN_NAME = 'Demo Fan';
process.env.SIM_TARGET_MS = '2000';
// Unit/integration tests never hit upstream cricket sites or start background feed loops.
process.env.LIVE_DISABLED = 'true';
process.env.NEWS_DISABLED = 'true';

afterAll(async () => {
  const { closeDb } = await import('../server/db');
  const { resetBus } = await import('../server/bus');
  const { closeRedis } = await import('../server/redis');
  await closeDb();
  await resetBus();
  await closeRedis();
});
