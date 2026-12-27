import type {
  AuthUser,
  Bucket,
  ChatMessage,
  LeaderboardResponse,
  MatchDetailPayload,
  MatchSummary,
  MyPrediction,
  WireBall,
} from './types';
import type {
  LiveAskResponse,
  LiveCommentaryAiResponse,
  LiveMatchDetailResponse,
  LiveMatchesResponse,
  LiveMatchInsightsResponse,
  MatchLoveSummaryResponse,
  NewsCategoriesResponse,
  NewsDigestResponse,
  NewsListResponse,
} from './portal-types';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

interface RequestOptions {
  method?: string;
  token?: string | null;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Network error — check your connection and try again.',
    );
  }

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const body = (data ?? {}) as {
      error?: unknown;
      message?: unknown;
      retryAfterSeconds?: unknown;
      details?: { retryAfterSeconds?: unknown } | unknown;
    };
    const retryRaw =
      body.retryAfterSeconds ??
      (body.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds ??
      res.headers.get('retry-after');
    const retry = Number(retryRaw);
    const code = typeof body.error === 'string' ? body.error : 'REQUEST_FAILED';
    const message =
      typeof body.message === 'string' && body.message
        ? body.message
        : `Request failed (${res.status}).`;
    throw new ApiClientError(
      res.status,
      code,
      message,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
      data,
    );
  }

  return data as T;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export function signup(input: { email: string; password: string; name: string }): Promise<AuthResponse> {
  return request<AuthResponse>('/api/auth/signup', { method: 'POST', body: input });
}

export function login(input: { email: string; password: string }): Promise<AuthResponse> {
  return request<AuthResponse>('/api/auth/login', { method: 'POST', body: input });
}

export function getGoogleAuthConfig(): Promise<{
  enabled: boolean;
  mode: 'google' | 'supabase' | 'none';
  clientId: string | null;
  supabaseUrl: string | null;
}> {
  return request('/api/auth/google/config');
}

export function loginWithGoogle(idToken: string): Promise<AuthResponse & { isNewUser?: boolean }> {
  return request<AuthResponse & { isNewUser?: boolean }>('/api/auth/google', {
    method: 'POST',
    body: { idToken },
  });
}

export function loginWithSupabaseToken(
  accessToken: string,
): Promise<AuthResponse & { isNewUser?: boolean }> {
  return request<AuthResponse & { isNewUser?: boolean }>('/api/auth/supabase', {
    method: 'POST',
    body: { accessToken },
  });
}

export async function getMe(token: string): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>('/api/auth/me', { token });
  return res.user;
}

export interface MatchDetailResponse {
  match: MatchDetailPayload;
}

export function getMatchDetail(matchId: string): Promise<MatchDetailResponse> {
  return request<MatchDetailResponse>(`/api/matches/${encodeURIComponent(matchId)}`);
}

export function getMatches(): Promise<{ matches: MatchSummary[] }> {
  return request<{ matches: MatchSummary[] }>('/api/matches');
}

export function getBallsSince(matchId: string, since: number, limit = 200): Promise<{ balls: WireBall[] }> {
  return request<{ balls: WireBall[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}&limit=${limit}`,
  );
}

export function placePrediction(
  matchId: string,
  token: string,
  body: { innings: number; over: number; bucket: Bucket },
): Promise<{ prediction: { id: number; innings: number; over: number; bucket: Bucket; status: string; createdAt: string } }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: 'POST',
    token,
    body,
  });
}

export async function getMyPredictions(matchId: string, token: string): Promise<MyPrediction[]> {
  const res = await request<{ predictions: MyPrediction[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    { token },
  );
  return res.predictions;
}

export function getLeaderboard(matchId: string, token?: string | null): Promise<LeaderboardResponse> {
  return request<LeaderboardResponse>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`, {
    token,
  });
}

export async function sendChat(matchId: string, token: string, text: string): Promise<ChatMessage> {
  const res = await request<{ message: ChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    { method: 'POST', token, body: { text } },
  );
  return res.message;
}

export async function getChat(matchId: string, limit = 60): Promise<ChatMessage[]> {
  const res = await request<{ messages: ChatMessage[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${limit}`,
  );
  return res.messages;
}

export interface AskToolTrace {
  tool: string;
  ms: number;
  ok: boolean;
}

export interface AskDetailedResponse {
  answer: string;
  tools?: AskToolTrace[];
  mode?: 'single' | 'parallel' | 'compare' | 'llm' | 'refusal';
  latencyMs?: number;
}

export async function askMatchDetailed(matchId: string, question: string): Promise<AskDetailedResponse> {
  return request<AskDetailedResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: 'POST',
    body: { question },
  });
}

export async function askMatch(matchId: string, question: string): Promise<string> {
  const res = await askMatchDetailed(matchId, question);
  return res.answer;
}

export async function simulateBall(matchId: string, token: string): Promise<WireBall> {
  const res = await request<{ ball: WireBall }>(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { method: 'POST', token, body: {} },
  );
  return res.ball;
}

// ── Portal: real live scores (Cricbuzz) + cricket news desk ──────────────────────────────────

export function getLiveMatches(signal?: AbortSignal): Promise<LiveMatchesResponse> {
  return request<LiveMatchesResponse>('/api/live/matches', { signal });
}

export function getLiveMatchDetail(id: string, signal?: AbortSignal): Promise<LiveMatchDetailResponse> {
  return request<LiveMatchDetailResponse>(`/api/live/matches/${encodeURIComponent(id)}`, { signal });
}

export function getNews(
  options: { category?: string | null; limit?: number } = {},
  signal?: AbortSignal,
): Promise<NewsListResponse> {
  const params = new URLSearchParams();
  if (options.category) params.set('category', options.category);
  if (options.limit) params.set('limit', String(options.limit));
  const query = params.toString();
  return request<NewsListResponse>(`/api/news${query ? `?${query}` : ''}`, { signal });
}

export function getNewsCategories(signal?: AbortSignal): Promise<NewsCategoriesResponse> {
  return request<NewsCategoriesResponse>('/api/news/categories', { signal });
}

export function getNewsDigest(
  options: { category?: string | null; refresh?: boolean } = {},
  signal?: AbortSignal,
): Promise<NewsDigestResponse> {
  const params = new URLSearchParams();
  if (options.category) params.set('category', options.category);
  if (options.refresh) params.set('refresh', '1');
  const query = params.toString();
  return request<NewsDigestResponse>(`/api/news/summary${query ? `?${query}` : ''}`, { signal });
}

export function getLiveMatchInsights(
  id: string,
  options: { refresh?: boolean } = {},
  signal?: AbortSignal,
): Promise<LiveMatchInsightsResponse> {
  const qs = options.refresh ? '?refresh=1' : '';
  return request<LiveMatchInsightsResponse>(`/api/live/matches/${encodeURIComponent(id)}/insights${qs}`, {
    signal,
  });
}

export function askLiveMatchApi(id: string, question: string): Promise<LiveAskResponse> {
  return request<LiveAskResponse>(`/api/live/matches/${encodeURIComponent(id)}/ask`, {
    method: 'POST',
    body: { question },
  });
}

export function enhanceLiveCommentaryApi(
  id: string,
  token: string,
): Promise<LiveCommentaryAiResponse> {
  return request<LiveCommentaryAiResponse>(
    `/api/live/matches/${encodeURIComponent(id)}/commentary-ai`,
    { method: 'POST', token, body: {} },
  );
}

export function getMatchLoves(token?: string | null): Promise<MatchLoveSummaryResponse> {
  return request<MatchLoveSummaryResponse>('/api/analytics/love', { token });
}

export function toggleMatchLoveApi(input: {
  matchId: string;
  matchLabel?: string | null;
  visitorId?: string | null;
  country?: string | null;
  token?: string | null;
}): Promise<{ loved: boolean; count: number }> {
  return request<{ loved: boolean; count: number }>('/api/analytics/love', {
    method: 'POST',
    token: input.token,
    body: {
      matchId: input.matchId,
      matchLabel: input.matchLabel ?? null,
      visitorId: input.visitorId ?? null,
      country: input.country ?? null,
    },
  });
}

export interface PushPublicKeyResponse {
  publicKey: string | null;
  enabled: boolean;
}

export function getPushPublicKey(): Promise<PushPublicKeyResponse> {
  return request<PushPublicKeyResponse>('/api/push/public-key');
}

export interface BrowserPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function subscribePush(
  token: string,
  subscription: BrowserPushSubscription,
): Promise<{ ok: boolean; subscription: { id: number; endpoint: string } }> {
  return request('/api/push/subscribe', { method: 'POST', token, body: subscription });
}

export function unsubscribePush(token: string, endpoint: string): Promise<{ ok: boolean; removed: boolean }> {
  return request('/api/push/unsubscribe', { method: 'POST', token, body: { endpoint } });
}
