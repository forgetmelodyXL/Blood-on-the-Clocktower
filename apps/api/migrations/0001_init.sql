-- 0001_init.sql：M1 持久化基线（§2.8）。所有时间点事件以毫秒 epoch 存 bigint，
-- 便于重放时原样恢复；人类可读时间仅用于运维查询。

CREATE TABLE users (
  id text PRIMARY KEY,
  nickname text NOT NULL,
  session_token_hash text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE scripts (
  id text PRIMARY KEY,
  script_id text NOT NULL,
  name text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  fingerprint text NOT NULL UNIQUE,
  source text NOT NULL CHECK (source IN ('builtin', 'imported')),
  owner_user_id text REFERENCES users (id) ON DELETE SET NULL,
  visibility text NOT NULL CHECK (visibility IN ('private', 'shared')),
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (script_id, version)
);

CREATE TABLE games (
  id text PRIMARY KEY,
  room_code text NOT NULL UNIQUE,
  script_id text NOT NULL,
  script_version_id text NOT NULL REFERENCES scripts (id),
  st_user_id text NOT NULL,
  seat_count integer NOT NULL CHECK (seat_count BETWEEN 2 AND 20),
  status text NOT NULL CHECK (status IN ('lobby', 'playing', 'ended')),
  phase text NOT NULL,
  day integer NOT NULL DEFAULT 0,
  seq integer NOT NULL DEFAULT 0,
  settings jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE INDEX games_status_idx ON games (status);

CREATE TABLE seats (
  game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  idx integer NOT NULL,
  user_id text,
  nickname text,
  alive boolean NOT NULL,
  ghost_vote_used boolean NOT NULL,
  true_role_id text,
  shown_role_id text,
  alignment text NOT NULL,
  tokens jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (game_id, idx)
);

CREATE TABLE events (
  game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  seq integer NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  actor_user_id text,
  visibility text NOT NULL,
  at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, seq)
);

CREATE TABLE chats (
  id text PRIMARY KEY,
  game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  channel text NOT NULL,
  sender_seat integer,
  text text NOT NULL,
  at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chats_game_channel_idx ON chats (game_id, channel, at);

-- 命令幂等表：进程重启后仍能拒绝重复命令（§2.6 ack 幂等）。
CREATE TABLE commands (
  game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  command_id text NOT NULL,
  seq integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, command_id)
);

CREATE INDEX commands_created_idx ON commands (created_at);
