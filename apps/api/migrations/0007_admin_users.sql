-- 0007_admin_users.sql：首次安装 setup 与超级管理员（§2.19 / §2.20，D48~D52）。
-- 首个 admin 由 setup 创建，因此这里只加列与约束，不写种子数据。

ALTER TABLE users ADD COLUMN role text NOT NULL DEFAULT 'user';
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'admin'));
ALTER TABLE users ADD COLUMN disabled_at timestamptz;
-- 禁用者可能是另一个管理员；被删号时置空，不连带删除审计对象。
ALTER TABLE users ADD COLUMN disabled_by text REFERENCES users (id) ON DELETE SET NULL;

-- 禁用导致的全站查询都按"未禁用"过滤，半索引足够。
CREATE INDEX users_active_idx ON users (created_at DESC) WHERE disabled_at IS NULL;

-- 审计（§2.20.6 / v1.24）：user_id 保留为既有语义（被操作账号），
-- 管理操作额外记录 actor/target 与禁用原因，只追加不删除。
ALTER TABLE auth_events ADD COLUMN actor_user_id text REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE auth_events ADD COLUMN target_user_id text REFERENCES users (id) ON DELETE SET NULL;
-- 禁用原因只落审计（2–100 字，trim 后按码点计）；enable / force_logout 不写。
ALTER TABLE auth_events ADD COLUMN reason text;

CREATE INDEX auth_events_kind_idx ON auth_events (kind, created_at DESC);
