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
`;
