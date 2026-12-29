-- 0002_auth_bots.sql：M1.5 账号与认证（§2.15.9）+ M0.5 测试机器人（§2.16）。
-- 身份只有一张 users 表：guest / account / bot 同行不同列，游客升级是 UPDATE 同一行。

ALTER TABLE users
  ADD COLUMN username text,
  ADD COLUMN password_hash text,
  ADD COLUMN recovery_code_hash text,
  ADD COLUMN kind text NOT NULL DEFAULT 'guest',
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN last_login_at timestamptz;

ALTER TABLE users
  ADD CONSTRAINT users_kind_check CHECK (kind IN ('guest', 'account', 'bot'));

-- 登录名大小写不敏感唯一（防 "Alice"/"alice" 冒充）；游客与机器人没有用户名。
CREATE UNIQUE INDEX users_username_key ON users (lower(username)) WHERE username IS NOT NULL;

-- 旧的游客会话列作废：M1.5 起会话只在 sessions 表，且只存 sha256。
ALTER TABLE users DROP COLUMN session_token_hash;

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  user_agent text,
  ip text
);

CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE auth_events (
  id bigserial PRIMARY KEY,
  user_id text REFERENCES users (id) ON DELETE SET NULL,
  ip text,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX auth_events_created_idx ON auth_events (created_at);

-- 测试局与机器人座位（§2.16.4）：正式局恒 false，清理任务与统计据此分流。
ALTER TABLE games ADD COLUMN is_test boolean NOT NULL DEFAULT false;
ALTER TABLE seats ADD COLUMN is_bot boolean NOT NULL DEFAULT false;
