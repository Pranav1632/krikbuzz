import { hashPassword } from '../auth';
import { getPool } from '../db';
import { createFreshState } from '../domain/cricket';
import { TEAM_A, TEAM_B } from '../domain/teams';

export const DEMO_MATCH_ID = 'demo';
export const DEMO_MATCH_NAME = `${TEAM_A.name} vs ${TEAM_B.name} — Live Demo`;

/** Idempotent: creates the demo match + initial match_state if absent. */
export async function ensureDemoMatch(): Promise<void> {
  await getPool().query(
    `INSERT INTO matches (id, name, team_a, team_b, overs_per_innings)
     VALUES ($1, $2, $3, $4, 20)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MATCH_ID, DEMO_MATCH_NAME, TEAM_A.name, TEAM_B.name],
  );
  await getPool().query(
    `INSERT INTO match_state (match_id, cycle, state, last_seq)
     VALUES ($1, 1, $2::jsonb, 0)
     ON CONFLICT (match_id) DO NOTHING`,
    [DEMO_MATCH_ID, JSON.stringify(createFreshState())],
  );
}

async function ensureSeededUser(input: {
  email: string;
  password: string;
  name: string;
  role: 'fan' | 'admin';
}): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const existing = await getPool().query(`SELECT id FROM users WHERE email = $1`, [email]);
  if ((existing.rowCount ?? 0) > 0) return;
  const passwordHash = await hashPassword(input.password);
  await getPool().query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    [email, passwordHash, input.name, input.role],
  );
}

/** Seeds the admin and demo fan accounts from environment variables (idempotent). */
export async function seedUsersFromEnv(): Promise<{ adminEmail: string | null; fanEmail: string | null }> {
  let adminEmail: string | null = null;
  let fanEmail: string | null = null;

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await ensureSeededUser({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      name: process.env.ADMIN_NAME || 'Match Admin',
      role: 'admin',
    });
    adminEmail = process.env.ADMIN_EMAIL.trim().toLowerCase();
  }

  if (process.env.SEED_FAN_EMAIL && process.env.SEED_FAN_PASSWORD) {
    await ensureSeededUser({
      email: process.env.SEED_FAN_EMAIL,
      password: process.env.SEED_FAN_PASSWORD,
      name: process.env.SEED_FAN_NAME || 'Demo Fan',
      role: 'fan',
    });
    fanEmail = process.env.SEED_FAN_EMAIL.trim().toLowerCase();
  }

  return { adminEmail, fanEmail };
}

export async function seedDatabase(): Promise<void> {
  await ensureDemoMatch();
  await seedUsersFromEnv();
}
