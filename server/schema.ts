// Full relational schema. Idempotent: safe to run on every boot (CREATE ... IF NOT EXISTS).
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  name text NOT NULL,
  team_a text NOT NULL,
  team_b text NOT NULL,
  overs_per_innings int NOT NULL DEFAULT 20,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS match_state (
  match_id text PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  cycle int NOT NULL DEFAULT 1,
  state jsonb NOT NULL,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  cycle int NOT NULL,
  innings int NOT NULL,
  over int NOT NULL,
  ball_in_over int NOT NULL,
  legal_ball_no int NOT NULL,
  batter text,
  non_striker text,
  bowler text,
  runs int NOT NULL,
  bat_runs int NOT NULL DEFAULT 0,
  extra_runs int NOT NULL DEFAULT 0,
  extra_type text,
  is_legal boolean NOT NULL,
  is_wicket boolean NOT NULL DEFAULT false,
  wicket_type text,
  dismissed text,
  score_runs int NOT NULL,
  score_wickets int NOT NULL,
  legal_balls int NOT NULL,
  commentary text,
  commentary_source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS balls_match_seq_idx ON balls (match_id, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle int NOT NULL,
  innings int NOT NULL,
  over int NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  runs int,
  points int,
  created_at timestamptz NOT NULL DEFAULT now(),
  scored_at timestamptz,
  UNIQUE (user_id, match_id, cycle, innings, over)
);

CREATE INDEX IF NOT EXISTS predictions_over_idx ON predictions (match_id, cycle, innings, over);

CREATE TABLE IF NOT EXISTS leaderboard_totals (
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points int NOT NULL DEFAULT 0,
  exact_hits int NOT NULL DEFAULT 0,
  near_hits int NOT NULL DEFAULT 0,
  scored_count int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_match_id_idx ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS moderation_events (
  id bigserial PRIMARY KEY,
  match_id text,
  user_id uuid,
  source text,
  category text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS innings_summaries (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle int NOT NULL,
  innings int NOT NULL,
  facts jsonb NOT NULL,
  summary text,
  highlights jsonb,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  endpoint text UNIQUE NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Real upstream cricket scores (Cricbuzz) mirrored as JSON snapshots. The poller keeps
-- the list warm; detail snapshots are written whenever a match page is refreshed so a
-- cold start or upstream outage can still serve the last known score.
CREATE TABLE IF NOT EXISTS live_matches (
  id text PRIMARY KEY,
  source text NOT NULL DEFAULT 'cricbuzz',
  source_id text NOT NULL,
  state text,
  status text,
  payload jsonb NOT NULL,
  detail jsonb,
  change_seq bigint NOT NULL DEFAULT 0,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS live_matches_updated_idx ON live_matches (updated_at DESC);

-- Scraped cricket news passed through the AI news desk (summary + category + tags).
CREATE TABLE IF NOT EXISTS news_articles (
  id text PRIMARY KEY,
  source text NOT NULL,
  source_label text NOT NULL,
  title text NOT NULL,
  url text UNIQUE NOT NULL,
  image_url text,
  excerpt text,
  context text,
  story_type text,
  summary text,
  category text NOT NULL DEFAULT 'Other',
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  published_at timestamptz,
  published_label text,
  ai_status text NOT NULL DEFAULT 'pending',
  ai_model text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  analyzed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS news_articles_category_idx ON news_articles (category, published_at DESC);
CREATE INDEX IF NOT EXISTS news_articles_published_idx ON news_articles (published_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS news_articles_status_idx ON news_articles (ai_status, published_at DESC NULLS LAST);

-- First-party analytics & operator monitoring (respects cookie consent on anonymous events).
CREATE TABLE IF NOT EXISTS user_events (
  id bigserial PRIMARY KEY,
  visitor_id text,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  match_id text,
  match_label text,
  country text NOT NULL DEFAULT 'ZZ',
  path text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_events_created_idx ON user_events (created_at DESC);
CREATE INDEX IF NOT EXISTS user_events_type_match_idx ON user_events (event_type, match_id);
CREATE INDEX IF NOT EXISTS user_events_country_idx ON user_events (country);
CREATE INDEX IF NOT EXISTS user_events_user_idx ON user_events (user_id, created_at DESC);

-- Tracks which matches visitors love (heart toggle), keyed by anonymous visitor_id or user:<id>.
CREATE TABLE IF NOT EXISTS match_loves (
  visitor_id text NOT NULL,
  match_id text NOT NULL,
  match_label text,
  country text NOT NULL DEFAULT 'ZZ',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visitor_id, match_id)
);

CREATE INDEX IF NOT EXISTS match_loves_match_idx ON match_loves (match_id);
`;
