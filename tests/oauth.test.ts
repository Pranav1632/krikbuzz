import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getGoogleClientId,
  getSupabaseAuthConfig,
  verifyGoogleIdToken,
  verifySupabaseAccessToken,
} from '@/server/auth';

describe('OAuth helpers (Google GIS + Supabase Auth)', () => {
  const saved = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.restoreAllMocks();
  });

  it('reports disabled cleanly when env vars are unset', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    expect(getGoogleClientId()).toBeNull();
    expect(getSupabaseAuthConfig()).toBeNull();
    await expect(verifyGoogleIdToken('dummy.token.value12345')).rejects.toMatchObject({
      status: 503,
      code: 'GOOGLE_AUTH_DISABLED',
    });
    await expect(verifySupabaseAccessToken('dummy.token.value12345')).rejects.toMatchObject({
      status: 503,
      code: 'SUPABASE_AUTH_DISABLED',
    });
  });

  it('reads Google & Supabase config and trims trailing slashes', () => {
    process.env.GOOGLE_CLIENT_ID = 'my-client-id.apps.googleusercontent.com';
    process.env.SUPABASE_URL = 'https://example.supabase.co/';
    process.env.SUPABASE_ANON_KEY = 'anon-key-123';

    expect(getGoogleClientId()).toBe('my-client-id.apps.googleusercontent.com');
    expect(getSupabaseAuthConfig()).toEqual({
      url: 'https://example.supabase.co',
      anonKey: 'anon-key-123',
    });
  });

  it('verifies a valid Supabase Auth /auth/v1/user payload and rejects invalid tokens', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-123';

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'uid-42',
          email: 'Fan@Example.com',
          user_metadata: { full_name: 'Priya Sharma' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const profile = await verifySupabaseAccessToken('valid-access-token-123456');
    expect(profile).toEqual({
      sub: 'uid-42',
      email: 'fan@example.com',
      name: 'Priya Sharma',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.supabase.co/auth/v1/user',
      expect.objectContaining({
        headers: {
          apikey: 'anon-key-123',
          Authorization: 'Bearer valid-access-token-123456',
        },
      }),
    );

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(verifySupabaseAccessToken('bad-access-token-123456')).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_SUPABASE_TOKEN',
    });
  });
});
