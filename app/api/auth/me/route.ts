import { withAuth } from '@/server/auth';
import { json } from '@/server/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/auth/me (Bearer) -> 200 {user}. */
export const GET = withAuth(async (_req, _ctx, user) => json({ user }));
