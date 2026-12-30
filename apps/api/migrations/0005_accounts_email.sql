-- 0005_accounts_email.sql：账号标识收敛为「昵称 + 邮箱」（§2.15.1 / §2.15.9 / D34）。
--
-- 两段式迁移的第一段：只做向后兼容的扩张。
--   旧 username 账号：email 为 NULL，仍可用旧用户名 + 密码登录，登录后必须补邮箱；
--   新注册账号：username 恒为 NULL，email 小写规范化后写入。
-- 第二段（存量账号全部补邮箱之后）由运维执行：
--   pnpm --filter @botc/api accounts:finalize
-- 该命令校验没有 email 为空的账号后，删除 users.username 与 users_username_key。

ALTER TABLE users
  ADD COLUMN email text,
  ADD COLUMN email_verified_at timestamptz;

-- 邮箱唯一：应用层 trim().toLowerCase() 规范化（不依赖 citext，D34）。
-- 部分索引只约束有邮箱的行，游客与旧账号不受影响。
CREATE UNIQUE INDEX users_email_key ON users (lower(email)) WHERE email IS NOT NULL;

-- 昵称唯一：只约束「已补邮箱的 account」。
-- 游客按设计允许重名；旧 username 账号在补邮箱前不参与，避免历史重名直接卡住迁移。
CREATE UNIQUE INDEX users_account_nickname_key ON users (lower(nickname))
  WHERE kind = 'account' AND email IS NOT NULL;

COMMENT ON COLUMN users.username IS
  '旧版登录名，仅存在于两段式迁移第一段；accounts:finalize 删除';
